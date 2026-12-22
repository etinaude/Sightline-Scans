// The editor's side of a scan's Info: the form's changes (kept per scan while the editor is open,
// so another tab, the Publish page or the list and back loses nothing), saved by themselves a
// moment after each change through the local server into the scan's folder; the photo made small
// enough; and putting the info online for a scan published already, without uploading its points
// again.
import { apiJson, message } from '#lib/api.ts';
import { cloud } from '#lib/cloud.svelte.ts';
import { firebase } from '#lib/firebase.ts';
import { smallPhoto } from '#lib/images.ts';
import {
	aboutText,
	afterSave,
	emptyInfo,
	INFO_PHOTOS,
	sameCloud,
	toCloud,
	type EntranceT,
	type FormFileT,
	type ShareT
} from '#lib/info.ts';
import { fileKey, findSame, sameInfo } from '#lib/publish.ts';
import { sameShare } from '#lib/share.ts';
import { sortTags } from '#lib/tags.ts';
import type { CloudFileT, CloudScanT, InfoAnswerT, InfoStateT, ScanT } from '#lib/types/types.ts';
import { deleteReplaced, uploadAttachment, uploadFolder, uploadPhoto } from '#lib/upload.ts';

type PhotoT = { blob: Blob; url: string; name: string };

// What the form begins from: the Info as saved, and the scan's name (its place's, library.py),
// cave and notes as they are.
export type InfoSourceT = InfoStateT & Pick<ScanT, 'name' | 'cave' | 'notes'>;

type DraftT = {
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
type SaveStateT = { busy: boolean; text: string; failed: boolean };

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

function isDirty(d: DraftT) {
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

// A photo chosen for the entrance, made small (images.ts smallPhoto).
export async function makePhoto(file: File): Promise<PhotoT> {
	const blob = await smallPhoto(file);
	const name = blob.type === 'image/webp' ? 'entrance.webp' : 'entrance.jpg';
	return { blob, url: URL.createObjectURL(blob), name };
}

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
		online.length === local.info_files.length && local.info_files.every((f) => findSame(f, online));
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
// gives a different file). Done once visitors get it: the link picture, and deleting the old files,
// go on behind.
export async function updateOnline(scan: CloudScanT, scanId: string, local: InfoSourceT) {
	cloud.checkNotPublishing(scan.id);
	const { db, fs } = await firebase();
	const info = local.info ?? emptyInfo();
	const folder = uploadFolder(scan.id);
	const same = sameInfo(local, scan);
	const files: Partial<CloudScanT['files']> = {};
	for (const p of INFO_PHOTOS) {
		const name = info[p.key];
		files[p.online] = name
			? (same.get(p.online) ?? (await uploadPhoto(scanId, p.key, folder, name)))
			: null;
	}
	const attachments: CloudFileT[] = [];
	for (const f of local.info_files)
		attachments.push(same.get(fileKey(f)) ?? (await uploadAttachment(scanId, folder, f.name)));
	const changes = {
		name: local.name,
		slug: await cloud.newSlug(scan.id, local.name),
		cave: local.cave ?? null,
		notes: local.notes ?? null,
		info: toCloud(info),
		attachments
	};
	const reshare = !sameShare(scan, { ...scan, ...changes, files: { ...scan.files, ...files } });
	// Taken off first: a link shows the scan's picture meanwhile, and should the new one not get
	// made (no connection, this tab closed), a scan without one is given it later (cloud).
	if (reshare) files.share = null;
	await fs.updateDoc(fs.doc(db, 'scans', scan.id), {
		...changes,
		...Object.fromEntries(Object.entries(files).map(([k, f]) => [`files.${k}`, f])),
		updatedAt: fs.serverTimestamp()
	});
	cloud.put({ ...scan, ...changes, files: { ...scan.files, ...files } });
	if (reshare) void cloud.makeShare(scan.id);
	const kept = new Set([...Object.values(files), ...attachments].map((f) => f?.path));
	const parts = Object.keys(files) as (keyof typeof files)[];
	const before = [...parts.map((part) => scan.files[part]), ...(scan.attachments ?? [])];
	void deleteReplaced(before.filter((f) => f && !kept.has(f.path)));
}
