// The editor's side of a scan's Info: the form's changes (kept per scan while the editor is open,
// so another tab, the Publish page or the list and back loses nothing), saved by themselves a
// moment after each change through the local server into the scan's folder; the photo made small
// enough; and putting the info online for a scan published already, without uploading its points
// again.
import { apiJson, message } from '#lib/api.ts';
import { cloud } from '#lib/cloud.svelte.ts';
import { smallPhoto } from '#lib/files.ts';
import { fileStore, firebase } from '#lib/firebase.ts';
import {
	aboutText,
	afterSave,
	emptyInfo,
	INFO_PHOTOS,
	sameCloud,
	sortTags,
	toCloud,
	type EntranceT,
	type FormFileT,
	type ShareT
} from '#lib/info.ts';
import { refreshShare } from '#lib/share.ts';
import type { CloudFileT, CloudScanT, InfoAnswerT, InfoStateT, ScanT } from '#lib/types/types.ts';
import { uploadAttachment, uploadFolder, uploadPhoto } from '#lib/upload.ts';

export type PhotoT = { blob: Blob; url: string; name: string };

// What the form begins from: the Info as saved, and the scan's name (its place's, library.py),
// cave and notes as they are.
export type InfoSourceT = InfoStateT & Pick<ScanT, 'name' | 'cave' | 'notes'>;

export type DraftT = {
	cave: string;
	description: string; // with the notes (info.ts aboutText)
	tags: string[];
	entrance: EntranceT | null;
	share: ShareT;
	photo: PhotoT | null | undefined; // undefined: as saved; null: taken away; or a new one
	files: FormFileT[];
	base: InfoSourceT; // what was saved when the draft began
};

// Saves wait this long after the last change, so typing isn't saved a letter at a time.
const SAVE_AFTER_MS = 1000;

// How the scan's last save went, for the form to show.
export type SaveStateT = { busy: boolean; text: string; failed: boolean };

const sameEntrance = (a: EntranceT | null, b: EntranceT | null) =>
	a === b || (a !== null && b !== null && a.lat === b.lat && a.lon === b.lon && a.alt === b.alt);

const sameFiles = (a: readonly FormFileT[], b: readonly FormFileT[]) =>
	a.length === b.length && a.every((f, i) => !f.file && f.name === b[i].name);

// The cave, only if it was changed: one the save gave stays the save's.
function changedCave(d: DraftT): { cave?: string } {
	const cave = d.cave.trim();
	return cave === (d.base.cave ?? '') ? {} : { cave };
}

// Whether what info.json holds (not the photo or the files) was changed.
function infoChanged(d: DraftT) {
	const s = d.base.info ?? emptyInfo();
	return (
		'cave' in changedCave(d) ||
		d.description.trim() !== aboutText(s.description, d.base.notes) ||
		sortTags(d.tags).join() !== sortTags(s.tags).join() ||
		!sameEntrance(d.entrance, s.entrance) ||
		(d.entrance !== null && d.share !== s.entrance_online)
	);
}

export function isDirty(d: DraftT) {
	return d.photo !== undefined || !sameFiles(d.files, d.base.info_files) || infoChanged(d);
}

class Drafts {
	all = $state<Record<string, DraftT>>({});
	saves = $state<Record<string, SaveStateT>>({});
	#guarding = false;
	#timers: Record<string, ReturnType<typeof setTimeout>> = {};
	#running: Record<string, Promise<void>> = {};
	#edits: Record<string, number> = {}; // changes made, to tell whether any came in while saving
	#onSaved: Record<string, (state: InfoAnswerT) => void> = {};

	// A change to the scan's draft: it's saved once the changes stop for a moment. `onSaved`
	// hears what the server then says is saved.
	changed(id: string, onSaved: (state: InfoAnswerT) => void) {
		this.#edits[id] = (this.#edits[id] ?? 0) + 1;
		this.#onSaved[id] = onSaved;
		clearTimeout(this.#timers[id]);
		this.#timers[id] = setTimeout(() => this.flush(id), SAVE_AFTER_MS);
	}

	// Save what's changed now, after any save in hand; resolves once it's all saved (or failed).
	async flush(id: string): Promise<void> {
		clearTimeout(this.#timers[id]);
		while (this.#running[id]) await this.#running[id];
		if (!this.dirty(id)) return;
		this.#running[id] = this.#saveNow(id).finally(() => delete this.#running[id]);
		await this.#running[id];
	}

	// Changes made while it saves stay in the draft, and are saved next.
	async #saveNow(id: string) {
		const d = this.all[id];
		const edits = this.#edits[id];
		const photo = d.photo;
		const sent = new Set(d.files.flatMap((f) => (f.file ? [f.file] : [])));
		this.saves[id] = { busy: true, text: 'Saving…', failed: false };
		try {
			const state = await this.save(id, d, (file) => {
				this.saves[id] = { busy: true, text: file ? `Saving ${file}…` : 'Saving…', failed: false };
			});
			this.#onSaved[id]?.(state);
			const base = { ...d.base, ...state };
			if (this.#edits[id] === edits) {
				const next = this.reset(id, base);
				// As typed: a space or a new line at the end is there to go on from.
				if (d.cave.trim() === next.cave) next.cave = d.cave;
				if (d.description.trim() === next.description) next.description = d.description;
			} else {
				d.base = base;
				if (photo && d.photo === photo) {
					URL.revokeObjectURL(photo.url);
					d.photo = undefined;
				}
				d.files = afterSave(d.files, sent, state.info_files);
			}
			this.saves[id] = { busy: false, text: 'Saved', failed: false };
		} catch (err) {
			this.saves[id] = { busy: false, text: `Not saved: ${message(err)}`, failed: true };
			// Some of it may be saved (the files before the one that failed): that's what the
			// changes are now from, so saving again does only the rest.
			try {
				const state = await apiJson<InfoAnswerT>(`library/${id}/info`);
				this.#onSaved[id]?.(state);
				d.base = { ...d.base, ...state };
				d.files = afterSave(d.files, sent, state.info_files);
			} catch {
				// Not reachable: the message above says why.
			}
		}
	}

	// The scan's draft, begun from what's saved if there's none.
	get(id: string, from: InfoSourceT): DraftT {
		if (!this.all[id]) {
			const s = from.info ?? emptyInfo();
			this.all[id] = {
				cave: from.cave ?? '',
				description: aboutText(s.description, from.notes),
				tags: [...s.tags],
				entrance: s.entrance ? { ...s.entrance } : null,
				share: s.entrance_online,
				photo: undefined,
				files: from.info_files.map((f) => ({ name: f.name, size: f.size })),
				base: from
			};
			this.#guard();
		}
		return this.all[id];
	}

	dirty(id: string) {
		const d = this.all[id];
		return Boolean(d && isDirty(d));
	}

	// Begin again from what's saved (after saving it, or to undo the changes).
	reset(id: string, from: InfoSourceT) {
		const d = this.all[id];
		if (d?.photo) URL.revokeObjectURL(d.photo.url);
		delete this.all[id];
		return this.get(id, from);
	}

	// Saved into the scan's folder: files taken away, then those added, the photo, then the rest.
	// Answers what the server says is saved. `progress` hears which file is being saved.
	private async save(
		id: string,
		d: DraftT,
		progress: (what: string) => void
	): Promise<InfoAnswerT> {
		const url = (name: string) => `library/${id}/info/files/${encodeURIComponent(name)}`;
		let state: InfoAnswerT | null = null;
		const kept = new Set(d.files.filter((f) => !f.file).map((f) => f.name));
		for (const f of d.base.info_files)
			if (!kept.has(f.name)) state = await apiJson(url(f.name), { method: 'DELETE' });
		for (const f of d.files)
			if (f.file) {
				progress(f.name);
				state = await apiJson(url(f.name), { method: 'PUT', blob: f.file });
			}
		progress('');
		if (d.photo === null) state = await apiJson(`library/${id}/info/photo`, { method: 'DELETE' });
		else if (d.photo)
			state = await apiJson(`library/${id}/info/photo`, { method: 'PUT', blob: d.photo.blob });
		if (infoChanged(d))
			state = await apiJson<InfoAnswerT>(`library/${id}/info`, {
				method: 'PUT',
				json: {
					...changedCave(d),
					...(d.base.notes ? { notes: '' } : {}), // they're in the description now
					description: d.description.trim(),
					tags: sortTags(d.tags),
					entrance: d.entrance,
					entrance_online: d.share
				}
			});
		return state ?? apiJson<InfoAnswerT>(`library/${id}/info`);
	}

	// A reload or closing the tab would lose unsaved changes: the browser asks first.
	#guard() {
		if (this.#guarding) return;
		this.#guarding = true;
		addEventListener('beforeunload', (e) => {
			if (Object.keys(this.all).some((id) => this.dirty(id))) e.preventDefault();
		});
	}
}

export const drafts = new Drafts();

// A photo chosen for the entrance, made small (files.ts smallPhoto).
export async function makePhoto(file: File): Promise<PhotoT> {
	const blob = await smallPhoto(file);
	const name = blob.type === 'image/webp' ? 'entrance.webp' : 'entrance.jpg';
	return { blob, url: URL.createObjectURL(blob), name };
}

// The same file online as here: by name and size, as files are uploaded as they are.
const sameAttachment = (a: { name: string; size: number }, b: { name: string; size: number }) =>
	a.name === b.name && a.size === b.size;

// Whether a scan here is published, but its online copy shows older info than what's saved.
export const onlineBehind = (online: CloudScanT | undefined, local: InfoSourceT) =>
	Boolean(online && !onlineMatches(online, local));

// Whether the online scan shows what's saved here.
function onlineMatches(scan: CloudScanT, local: InfoSourceT) {
	const info = local.info ?? emptyInfo();
	const photos = INFO_PHOTOS.every((p) =>
		info[p.key] ? scan.files[p.online]?.size === local[p.local]?.size : !scan.files[p.online]
	);
	const online = scan.attachments ?? [];
	const files =
		online.length === local.info_files.length &&
		local.info_files.every((f) => online.some((o) => sameAttachment(o, f)));
	return (
		photos &&
		files &&
		scan.name === local.name &&
		(scan.cave ?? null) === (local.cave ?? null) &&
		(scan.notes ?? null) === (local.notes ?? null) &&
		sameCloud(scan.info, toCloud(info))
	);
}

// Put what's saved here online for a scan published already: its name, cave, notes, `info`, and
// the photos and files that changed (each new one in an upload folder of its own, so a link never
// gives a different file; the old ones are then deleted).
export async function updateOnline(
	scan: CloudScanT,
	scanId: string,
	local: InfoSourceT
): Promise<CloudScanT> {
	cloud.checkNotPublishing(scan.id);
	const { db, fs } = await firebase();
	const info = local.info ?? emptyInfo();
	const folder = uploadFolder(scan.id);
	const old = INFO_PHOTOS.map((p) => scan.files[p.online] ?? null);
	const photos: Partial<CloudScanT['files']> = {};
	for (const [i, p] of INFO_PHOTOS.entries()) {
		const name = info[p.key];
		if (!name) photos[p.online] = null;
		else if (old[i] && old[i].size === local[p.local]?.size) photos[p.online] = old[i];
		else photos[p.online] = await uploadPhoto(scanId, p.key, folder, name);
	}
	const before = scan.attachments ?? [];
	const attachments: CloudFileT[] = [];
	for (const f of local.info_files)
		attachments.push(
			before.find((o) => sameAttachment(o, f)) ?? (await uploadAttachment(scanId, folder, f.name))
		);
	const online = toCloud(info);
	const changes = {
		name: local.name,
		slug: await cloud.newSlug(scan.id, local.name),
		cave: local.cave ?? null,
		notes: local.notes ?? null,
		info: online,
		attachments
	};
	await fs.updateDoc(fs.doc(db, 'scans', scan.id), {
		...changes,
		...Object.fromEntries(Object.entries(photos).map(([k, f]) => [`files.${k}`, f])),
		updatedAt: fs.serverTimestamp()
	});
	const next = await refreshShare({ ...scan, ...changes, files: { ...scan.files, ...photos } });
	cloud.scans = cloud.scans.map((s) => (s.id === scan.id ? next : s));
	const kept = new Set([...Object.values(photos), ...attachments].map((f) => f?.path));
	const gone = [...old, ...before].filter((f): f is CloudFileT => Boolean(f) && !kept.has(f!.path));
	if (gone.length) {
		const { storage, st } = await fileStore();
		// The update is done: a file that can't be deleted only takes space.
		await Promise.all(gone.map((f) => st.deleteObject(st.ref(storage, f.path)).catch(() => {})));
	}
	return next;
}
