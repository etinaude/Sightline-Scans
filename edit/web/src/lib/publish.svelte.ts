// Publishing a local scan: the server prepares the copies (publish.py); the browser uploads them
// with the Info's and markers' photos and files, then writes the document last, so a scan is never
// listed before its files are there. A failed or cancelled upload resumes where it stopped. The
// picture goes as WebP, several times smaller than the PNG made. Raw recordings, if asked, go last,
// each compressed by the server first, one at a time so its cache never holds them all.
import { api, apiJson, message, pollBuild } from '#lib/api.ts';
import { cloud, removeUnused } from '#lib/cloud.svelte.ts';
import { disposition, toThumb } from '#lib/files.ts';
import { fbMessage, fileStore, firebase } from '#lib/firebase.ts';
import { INFO_PHOTOS, toCloud } from '#lib/info.ts';
import {
	infoPhotos,
	ORDER,
	recordingSize,
	recordingsToSend,
	sameOnline,
	uploadList
} from '#lib/publish.ts';
import { refreshShare } from '#lib/share.ts';
import { SPACING } from '#lib/spacing.ts';
import type {
	CloudFileT,
	CloudRecordingT,
	CloudScanT,
	ManifestT,
	PublishBuildT,
	PublishPartT,
	RecordingBuildT,
	RecordingT,
	ScanDetailT
} from '#lib/types/types.ts';
import {
	sendFile,
	type StartedT,
	uploadAttachment,
	uploadFolder,
	uploadMarkerPhoto,
	uploadPhoto,
	uploadRecordingFile
} from '#lib/upload.ts';
import type { CameraT } from '#lib/viewer/viewer.ts';

// What the Publish page asks (the name, cave and notes are the Info tab's). recordings: the ids
// of the raw recordings to publish with it, none unless asked.
export type FormT = {
	labels: string[];
	public: boolean;
	startView: CameraT | null; // where its 3D view opens online; null: the whole scan
	recordings: string[];
};

// A camera to the millimetre: the document keeps no more than the view needs.
const mm = (v: number) => Math.round(v * 1000) / 1000;
const stored = (c: CameraT): CameraT => ({
	position: c.position.map(mm) as CameraT['position'],
	target: c.target.map(mm) as CameraT['target'],
	projection: c.projection,
	height: mm(c.height)
});

export type StageT = 'idle' | 'preparing' | 'ready' | 'uploading' | 'done' | 'failed';

// The most markers a document may have (firestore.rules).
const MARKERS_MAX = 2000;

// The prepared PNG picture as WebP, or null to send the PNG as it is (it can't be converted).
async function webp(png: Blob) {
	try {
		const img = await createImageBitmap(png);
		const canvas = document.createElement('canvas');
		canvas.width = img.width;
		canvas.height = img.height;
		canvas.getContext('2d')!.drawImage(img, 0, 0);
		img.close();
		const pic = await toThumb(canvas);
		return pic.blob.type === 'image/webp' ? pic : null;
	} catch {
		return null;
	}
}

// How a download is saved: every point and the small copy under the scan's name; the rest is
// only shown.
const downloadAs = (part: PublishPartT, scanName: string, fileName: string) =>
	part === 'raw' || part === 'small'
		? disposition(part === 'small' ? `${scanName} (small)` : scanName, fileName)
		: undefined;

// A file's md5 as Storage has it, for uploads from before documents kept md5s; null if it can't
// be read (gone, say), so it's uploaded again.
async function onlineMd5(f: CloudFileT) {
	const { storage, st } = await fileStore();
	try {
		return (await st.getMetadata(st.ref(storage, f.path))).md5Hash ?? null;
	} catch {
		return null;
	}
}

// The parts of a local scan's details a published scan keeps: only what the pages show, as plain
// values (Firestore takes no nested lists, such as each merged file's transform). The markers'
// photos are the files uploaded for them.
function facts(d: ScanDetailT, m: ManifestT, photo: (name: string) => CloudFileT | undefined) {
	const report = d.report;
	const merge = d.kind === 'final' ? (report?.merge ?? null) : report;
	const walls = report?.walls;
	return {
		savedAt: d.saved,
		levelled: d.levelled,
		// The walls as published: simplified for the browser, so fewer triangles than saved.
		walls: walls
			? { triangles: m.mesh?.triangles ?? walls.triangles, spacing_m: walls.spacing_m }
			: null,
		trims: report?.trims?.length ?? 0,
		markers: d.markers_list.slice(0, MARKERS_MAX).map((mk) => {
			const photos = (mk.photos ?? []).map(photo).filter((f): f is CloudFileT => Boolean(f));
			const marker = { name: mk.name, note: mk.note ?? '', p: mk.p.slice(0, 3) };
			return photos.length ? { ...marker, photos } : marker;
		}),
		merge: merge?.files
			? {
					points: merge.points ?? 0,
					files: merge.files.map((f) => ({
						label: f.label,
						index: f.index,
						points_used: f.points_used,
						fit: f.fit
							? { overlap: f.fit.overlap, agreement: f.fit.agreement, rms_m: f.fit.rms_m }
							: null
					}))
				}
			: null,
		source: { folder: d.folder, kind: d.kind, key: d.key }
	};
}

// Delete what was sent for a new scan whose publish stopped part way: nothing else would, as it has
// no document. Unless it has: the answer to writing it can be lost.
async function removeUnpublished(docId: string) {
	if (!(await cloud.get(docId))) await removeUnused(docId);
}

class Publisher {
	scanId = $state(''); // the local scan's library id
	// The point spacing asked for (cm), which names the copies on the server: the manifest's is the
	// one used, coarser if this one kept too many points.
	spacing = $state(SPACING);
	stage = $state<StageT>('idle');
	build = $state.raw<PublishBuildT | null>(null);
	sent = $state(0);
	total = $state(0);
	current = $state(''); // the file being uploaded
	compressing = $state<{ name: string; progress: number } | null>(null); // a raw recording
	error = $state<string | null>(null);
	published = $state<string | null>(null); // the online scan's id, once done
	slug = $state(''); // and its slug, for its address

	#run = 0; // which prepare() is current: the scan or spacing may change before it ends
	#task: { cancel(): boolean } | null = null;
	#compressing: string | null = null; // the recording being compressed, to cancel
	#cancelled = false;
	#editedSince = false; // something changed since the publish began
	// Where the last publish went: an online scan it updated (existing), or a new one's id.
	#target: { docId: string; folder: string; existing: boolean } | null = null;
	// By part, an Info photo's key online (INFO_PHOTOS), `file:${name}:${size}`, a marker's
	// `photo:${name}`, or a recording's file's `rec:${id}/${name}`.
	#uploaded = new Map<string, CloudFileT>();
	// The local Info photo each uploaded one was of, so one changed or taken off since is not
	// published from an earlier try.
	#photoOf = new Map<string, string>();
	#recorded = new Map<string, CloudRecordingT>(); // recordings sent whole, by id

	get manifest(): ManifestT | null {
		return this.build?.manifest ?? null;
	}

	// Make the copies (or find them made) for a scan at a point spacing.
	async prepare(scanId: string, spacing: number) {
		if (this.stage === 'uploading') return; // another scan's: it reads this one's copies
		const run = ++this.#run;
		const current = () => run === this.#run;
		if (scanId !== this.scanId || spacing !== this.spacing) this.#forget(); // other files
		this.scanId = scanId;
		this.spacing = spacing;
		this.stage = 'preparing';
		this.error = null;
		this.build = null;
		try {
			const b = await pollBuild(
				await apiJson<PublishBuildT>(`library/${scanId}/publish`, {
					method: 'POST',
					json: { spacing }
				}),
				() => apiJson<PublishBuildT>(`library/${scanId}/publish?spacing=${spacing}`),
				{ everyMs: 500, going: current, busy: (b) => (this.build = b) }
			);
			if (!current()) return;
			this.build = b;
			if (b.state === 'done' && b.manifest) this.stage = 'ready';
			else {
				this.stage = 'failed';
				this.error = b.error || (b.state === 'cancelled' ? 'Cancelled' : "Couldn't prepare it");
			}
		} catch (err) {
			if (!current()) return;
			this.stage = 'failed';
			this.error = message(err);
		}
	}

	async cancelPrepare() {
		const run = ++this.#run;
		await api(`library/${this.scanId}/publish/cancel?spacing=${this.spacing}`, {
			method: 'POST'
		}).catch(() => {});
		if (run === this.#run) this.stage = 'idle'; // else others were asked for meanwhile
	}

	// What of a scan published before can stay online: its copies that are the same as these
	// (by md5), and its Info's photos and files and markers' photos that are the same (by name and
	// size, as updateOnline). Keyed as #uploaded is. Empty for a new scan.
	async kept(
		detail: ScanDetailT,
		m: ManifestT,
		existing: CloudScanT | null
	): Promise<Map<string, CloudFileT>> {
		const kept = new Map<string, CloudFileT>();
		if (!existing) return kept;
		for (const part of ORDER) {
			const now = m.files[part];
			const old = existing.files[part];
			if (!now?.md5 || !old) continue;
			const md5 = old.md5 ?? (part === 'thumb' ? null : await onlineMd5(old));
			if (md5 === now.md5) kept.set(part, old);
		}
		return new Map([...kept, ...sameOnline(detail, existing)]);
	}

	// Upload the prepared copies and write the document: a new online scan (separate, or never
	// published), or the one published before, for which only what changed is uploaded; the files
	// it no longer uses are then deleted.
	// local: the raw recordings on this computer, to send those of form.recordings not online yet.
	async publish(detail: ScanDetailT, form: FormT, separate: boolean, local: RecordingT[] = []) {
		const m = this.manifest;
		if (!m || this.stage === 'uploading') return;
		// As they are now: the Publish page of another scan can't change what this one uploads.
		const { scanId, spacing } = this;
		this.stage = 'uploading';
		this.error = null;
		this.#cancelled = this.#editedSince = false;
		try {
			const { db, fs } = await firebase();
			const { storage, st } = await fileStore();
			// Which online scan is this one's, and its files, from the owner's list as it is now:
			// without the hidden scans it would be published twice, and a file deleted since the list
			// was read (in another tab, on the website) would be kept.
			await cloud.refresh();
			if (cloud.error) throw new Error(`Couldn't read the online library: ${cloud.error}`);
			const existing = separate ? null : (cloud.fromSource(detail.folder) ?? null);
			// A retry carries on with the new scan it started; never with one published before (once
			// "a separate new scan" is ticked, that one must stay as it is).
			const retry = this.#target && !this.#target.existing ? this.#target.docId : null;
			const docId = existing?.id ?? retry ?? fs.doc(fs.collection(db, 'scans')).id;
			cloud.publishing = docId;
			if (this.#target?.docId !== docId) this.#letGo();
			this.#target ??= { docId, folder: uploadFolder(docId), existing: Boolean(existing) };
			const { folder } = this.#target;
			// The scan may have changed since an earlier try, on this computer: mapped again, say.
			for (const part of ORDER)
				if (this.#uploaded.get(part)?.md5 !== m.files[part]?.md5) this.#uploaded.delete(part);
			const photoNow = (p: (typeof INFO_PHOTOS)[number]) => {
				const local = detail[p.local];
				const name = detail.info?.[p.key];
				return local && name ? `${name}:${local.size}:${local.modified}` : null;
			};
			for (const p of INFO_PHOTOS)
				if (this.#photoOf.get(p.online) !== photoNow(p)) this.#uploaded.delete(p.online);
			const kept = await this.kept(detail, m, existing);
			const file = (key: string) => this.#uploaded.get(key) ?? kept.get(key);
			const toSend = recordingsToSend(form.recordings, local, existing);
			// The bytes of each upload in order, for the bar: a copy sent by an earlier try as it went
			// (the picture as WebP). The picture and the recordings change as they're made.
			const isPart = (key: string) => (ORDER as string[]).includes(key);
			const sizes = new Map(
				uploadList(detail, m, kept, toSend).map(({ key, size }) => [
					key,
					(isPart(key) ? this.#uploaded.get(key)?.size : undefined) ?? size
				])
			);
			const sum = () => [...sizes.values()].reduce((n, b) => n + b, 0);
			const resize = (key: string, size: number) => {
				sizes.set(key, size);
				this.total = sum();
			};
			// Where an upload's bytes start on the bar.
			const at = (key: string) => {
				let n = 0;
				for (const [k, b] of sizes) {
					if (k === key) break;
					n += b;
				}
				return n;
			};
			this.total = sum();
			// Each sent once (a retry skips those sent), its progress counted on from `from` bytes.
			const send = async (
				key: string,
				label: string,
				from: number,
				upload: (sent: (bytes: number) => void, started: StartedT) => Promise<CloudFileT>
			) => {
				this.sent = from;
				if (this.#uploaded.has(key)) return;
				this.#stopIfCancelled();
				this.current = label;
				const up = await upload(
					(bytes) => (this.sent = from + bytes),
					(task) => {
						this.#task = task;
						if (this.#cancelled) task.cancel(); // pressed while the file was read
					}
				);
				this.#task = null;
				this.#uploaded.set(key, up);
			};
			for (const part of ORDER) {
				if (!sizes.has(part)) continue;
				await send(part, m.files[part]!.name, at(part), async (sent, started) => {
					let f = m.files[part]!;
					let blob = await (
						await api(`library/${scanId}/publish/${f.name}?spacing=${spacing}`)
					).blob();
					const pic = part === 'thumb' ? await webp(blob) : null;
					if (pic) {
						f = { ...f, name: pic.name, size: pic.blob.size, contentType: pic.blob.type };
						blob = pic.blob;
						resize(part, f.size);
					}
					const meta = {
						contentType: f.contentType,
						contentDisposition: downloadAs(part, detail.name, f.name)
					};
					const { path, url } = await sendFile(`${folder}/${f.name}`, blob, meta, sent, started);
					return { ...f, path, url };
				});
			}
			// Copies kept from before download under the scan's name as it is now.
			if (existing && existing.name !== detail.name)
				for (const part of ['raw', 'small'] as const) {
					const k = kept.get(part);
					if (k)
						await st.updateMetadata(st.ref(storage, k.path), {
							contentDisposition: downloadAs(part, detail.name, k.name)
						});
				}
			for (const p of infoPhotos(detail))
				if (sizes.has(p.online))
					await send(p.online, p.name, at(p.online), async (sent, started) => {
						const up = await uploadPhoto(scanId, p.key, folder, p.name, sent, started);
						this.#photoOf.set(p.online, photoNow(p)!);
						return up;
					});
			for (const a of detail.info_files) {
				const key = `file:${a.name}:${a.size}`;
				if (sizes.has(key))
					await send(key, a.name, at(key), (sent, started) =>
						uploadAttachment(scanId, folder, a.name, sent, started)
					);
			}
			for (const p of detail.marker_photos) {
				const key = `photo:${p.name}`;
				if (sizes.has(key))
					await send(key, `photos/${p.name}`, at(key), (sent, started) =>
						uploadMarkerPhoto(scanId, folder, p.name, sent, started)
					);
			}
			const recordings: CloudRecordingT[] = [];
			for (const id of form.recordings) {
				const was = existing?.recordings?.find((r) => r.id === id);
				const r = toSend.find((l) => l.id === id);
				if (was) recordings.push(was);
				if (!r) continue; // online already, or no longer on this computer
				const before = this.#recorded.get(id);
				if (before) {
					recordings.push(before);
					resize(`rec:${id}`, recordingSize(before));
					continue;
				}
				const made = await this.#compress(r);
				resize(`rec:${r.id}`, recordingSize({ files: made }));
				let from = at(`rec:${r.id}`);
				const files: CloudFileT[] = [];
				for (const f of made) {
					const key = `rec:${r.id}/${f.name}`;
					await send(key, `${r.name}/${f.name}`, from, (sent, started) =>
						uploadRecordingFile(r.id, folder, f, sent, started)
					);
					files.push(this.#uploaded.get(key)!);
					from += f.size;
				}
				const whole = { id: r.id, name: r.name, duration_s: r.duration_s, files };
				this.#recorded.set(id, whole);
				recordings.push(whole);
			}
			this.sent = this.total;
			this.current = '';
			const files = {
				...Object.fromEntries(
					[...ORDER, ...INFO_PHOTOS.map((p) => p.online)].map((p) => [p, file(p) ?? null])
				),
				// Still right if its picture is the same; else made again once the list is read.
				card: existing?.files.card ?? null
			} as CloudScanT['files'];
			const attachments = detail.info_files.map((a) => file(`file:${a.name}:${a.size}`)!);
			const slug = await cloud.newSlug(existing?.id ?? null, detail.name);
			this.#stopIfCancelled(); // the last chance: after this it's online
			const data = {
				name: detail.name,
				slug,
				cave: detail.cave ?? null,
				notes: detail.notes ?? null,
				labels: form.labels,
				public: form.public,
				...facts(detail, m, (name) => file(`photo:${name}`)),
				createdAt: existing?.createdAt ?? fs.serverTimestamp(),
				updatedAt: fs.serverTimestamp(),
				points: m.points,
				smallPoints: m.smallPoints,
				spacing: m.spacing,
				view: m.view,
				mesh: m.mesh,
				files,
				info: detail.info ? toCloud(detail.info) : undefined, // the Info tab's, as saved
				attachments,
				recordings,
				format: 1,
				// Only when set: the rules deployed before start views allow no such field.
				...(form.startView && { startView: stored(form.startView) })
			};
			await fs.setDoc(fs.doc(db, 'scans', docId), data);
			const used = [
				...Object.values(files),
				...attachments,
				...detail.marker_photos.map((p) => file(`photo:${p.name}`)),
				...recordings.flatMap((r) => r.files)
			];
			// Published already: a file that can't be deleted only takes space.
			await removeUnused(docId, new Set(used.flatMap((f) => (f ? [f.path] : [])))).catch(() => {});
			await refreshShare({ id: docId, name: data.name, cave: data.cave, files });
			this.#target = null;
			this.#letGo();
			// Only now: publishing again before the clean-up ended would have it delete the new
			// run's files, and forget what that run had sent.
			this.published = docId;
			this.slug = data.slug;
			this.stage = this.#editedSince ? 'ready' : 'done';
			cloud.refresh();
		} catch (err) {
			this.#task = null;
			this.compressing = null;
			this.stage = 'failed';
			this.error = this.#cancelled
				? 'Cancelled: Publish again carries on where it stopped.'
				: fbMessage(err);
		} finally {
			cloud.publishing = null;
		}
	}

	// Something that goes online changed: once published, it can be published again, as an update.
	edited() {
		this.#editedSince = true;
		if (this.stage === 'done') this.stage = 'ready';
	}

	// The online scan was deleted: what was done for it is no more.
	unpublished(docId: string) {
		if (this.#target?.docId === docId) this.#forget();
		if (this.published === docId) {
			this.published = null;
			if (this.stage === 'done') this.stage = this.manifest ? 'ready' : 'idle';
		}
	}

	cancelUpload() {
		this.#cancelled = true;
		this.#task?.cancel();
		const id = this.#compressing;
		if (id) api(`recordings/${id}/cancel`, { method: 'POST' }).catch(() => {});
	}

	// A raw recording compressed by the server (or found compressed): its files to upload.
	async #compress(r: RecordingT) {
		this.#stopIfCancelled();
		this.#compressing = r.id;
		this.compressing = { name: r.name, progress: 0 };
		try {
			const b = await pollBuild(
				await apiJson<RecordingBuildT>(`recordings/${r.id}`, { method: 'POST' }),
				() => {
					this.#stopIfCancelled();
					return apiJson<RecordingBuildT>(`recordings/${r.id}`);
				},
				{
					everyMs: 500,
					busy: (b) => (this.compressing = { name: r.name, progress: b.progress ?? 0 })
				}
			);
			this.#stopIfCancelled();
			if (b.state !== 'done' || !b.manifest)
				throw new Error(b.error || `Couldn't compress the recording ${r.name}`);
			return b.manifest.files;
		} finally {
			this.#compressing = null;
			this.compressing = null;
		}
	}

	#stopIfCancelled() {
		if (this.#cancelled) throw new Error('Cancelled');
	}

	#forget() {
		this.#letGo();
		this.published = null;
	}

	// What the last publish sent, and where to, isn't carried on with.
	#letGo() {
		const dropped = this.#target;
		if (dropped && !dropped.existing) void removeUnpublished(dropped.docId).catch(() => {});
		this.#target = null;
		this.#uploaded.clear();
		this.#photoOf.clear();
		this.#recorded.clear();
	}
}

export const publisher = new Publisher();

// A reload or closing the tab would stop an upload, and a new scan's would start over.
if (typeof window !== 'undefined')
	addEventListener('beforeunload', (e) => {
		if (publisher.stage === 'uploading') e.preventDefault();
	});
