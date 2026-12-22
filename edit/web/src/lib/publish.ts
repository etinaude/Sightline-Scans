// What publishing a local scan uploads, from what's here and what's online already: one list for
// the Publish page's estimate and the progress of the publish itself, so the two agree.
import { fmtSize } from '#lib/files.ts';
import { INFO_PHOTOS, toCloud } from '#lib/info.ts';
import type {
	CloudFileT,
	CloudScanT,
	ManifestT,
	PublishPartT,
	RecordingT,
	ScanDetailT
} from '#lib/types/types.ts';
import type { CameraT } from '#lib/viewer/viewer.ts';

// Small files first, so most of the work left is the one big file.
export const ORDER: PublishPartT[] = ['thumb', 'view', 'mesh', 'small', 'raw'];

// A recording's zstd size over its own, to say about how much it uploads before it's compressed:
// 0.49 on Mid-360S bags (2026-12-18).
export const PACKED = 0.5;
export const recordingSize = (r: Pick<RecordingT, 'files'>) =>
	r.files.reduce((n, f) => n + f.size, 0);

// One file to upload, or a raw recording, before it's compressed into its files. Its key, which
// what's sent or stays online is found by too, is a copy's part, an Info photo's key online
// (INFO_PHOTOS), or one of those below.
export type UploadT = { key: string; name: string; size: number };

const PHOTO = 'photo:';
const RECORDING = 'rec:';
export const fileKey = (f: { name: string; size: number }) => `file:${f.name}:${f.size}`;
export const photoKey = (name: string) => PHOTO + name; // a marker's
export const recordingKey = (id: string) => RECORDING + id;

// The Info's photos the scan has.
export const infoPhotos = (d: ScanDetailT) =>
	INFO_PHOTOS.flatMap((p) => {
		const local = d[p.local];
		const name = d.info?.[p.key];
		return local && name ? [{ ...p, name, size: local.size }] : [];
	});

type FileT = { name: string; size: number };

// The same file online as here: by name and size, as files are uploaded as they are.
export const findSame = (f: FileT, online: readonly CloudFileT[]) =>
	online.find((o) => o.name === f.name && o.size === f.size);

// The Info's photos and files of a scan published before that can stay online. Keyed as UploadT.
export function sameInfo(
	local: Pick<ScanDetailT, 'info_photo' | 'info_cover' | 'info_files'>,
	existing: CloudScanT
): Map<string, CloudFileT> {
	const kept = new Map<string, CloudFileT>();
	for (const p of INFO_PHOTOS) {
		const old = existing.files[p.online];
		if (old && old.size === local[p.local]?.size) kept.set(p.online, old);
	}
	for (const f of local.info_files) {
		const old = findSame(f, existing.attachments ?? []);
		if (old) kept.set(fileKey(f), old);
	}
	return kept;
}

// And the markers' photos too.
export function sameOnline(d: ScanDetailT, existing: CloudScanT): Map<string, CloudFileT> {
	const kept = sameInfo(d, existing);
	const photos = existing.markers.flatMap((mk) => mk.photos ?? []);
	for (const p of d.marker_photos) {
		const old = findSame(p, photos);
		if (old) kept.set(photoKey(p.name), old);
	}
	return kept;
}

// Of the raw recordings chosen, those to send: here, and not online with the scan already (a
// recording never changes).
export function recordingsToSend(
	ids: readonly string[],
	local: readonly RecordingT[],
	existing: CloudScanT | null
): RecordingT[] {
	const online = new Set(existing?.recordings?.map((r) => r.id));
	return ids.flatMap((id) => {
		const r = local.find((l) => l.id === id);
		return r && !online.has(id) ? [r] : [];
	});
}

// In the order they go: the copies, the Info's photos and files, the markers' photos, then the
// raw recordings to send (about PACKED of their size); less what can stay online (`kept`).
export function uploadList(
	d: ScanDetailT,
	m: ManifestT,
	kept: ReadonlyMap<string, unknown>,
	recordings: readonly RecordingT[]
): UploadT[] {
	const list: UploadT[] = [];
	const add = (key: string, name: string, size: number) => {
		if (!kept.has(key)) list.push({ key, name, size });
	};
	for (const part of ORDER) {
		const f = m.files[part];
		if (f) add(part, f.name, f.size);
	}
	for (const p of infoPhotos(d)) add(p.online, p.name, p.size);
	for (const a of d.info_files) add(fileKey(a), a.name, a.size);
	for (const p of d.marker_photos) add(photoKey(p.name), p.name, p.size);
	for (const r of recordings)
		add(recordingKey(r.id), r.name, Math.round(recordingSize(r) * PACKED));
	return list;
}

// The bytes of each upload of a list, for the bar. They change as the uploads are made: the
// picture's as WebP, a recording's once it's compressed.
export class Sizes {
	#sizes: Map<string, number>;

	constructor(list: readonly UploadT[]) {
		this.#sizes = new Map(list.map(({ key, size }) => [key, size]));
	}

	has(key: string) {
		return this.#sizes.has(key);
	}

	set(key: string, size: number) {
		this.#sizes.set(key, size);
	}

	get total() {
		return [...this.#sizes.values()].reduce((n, b) => n + b, 0);
	}

	// Where an upload's bytes start on the bar.
	start(key: string) {
		let n = 0;
		for (const [k, b] of this.#sizes) {
			if (k === key) break;
			n += b;
		}
		return n;
	}
}

const LABELS: Record<string, string> = {
	thumb: 'Picture',
	view: 'Viewer points',
	mesh: 'Viewer walls',
	small: 'Small copy',
	raw: 'Every point',
	...Object.fromEntries(INFO_PHOTOS.map((p) => [p.online, p.label]))
};

// An upload list in words, the markers' photos together: "Picture 12 kB · Every point 1.2 GB".
export function uploadText(list: readonly UploadT[]): string {
	const sizes = new Map<string, number>();
	for (const { key, name, size } of list) {
		const label = key.startsWith(PHOTO)
			? 'Marker photos'
			: key.startsWith(RECORDING)
				? `${name} (about)`
				: (LABELS[key] ?? name);
		sizes.set(label, (sizes.get(label) ?? 0) + size);
	}
	return [...sizes].map(([label, size]) => `${label} ${fmtSize(size)}`).join(' · ');
}

// The most markers a document may have (firestore.rules).
const MARKERS_MAX = 2000;

// What a published scan's document keeps of the local one and its copies: only what the pages show,
// as plain values (Firestore takes no nested lists, such as each merged file's transform). The markers'
// photos are the files uploaded for them.
export function scanFields(
	d: ScanDetailT,
	m: ManifestT,
	photo: (name: string) => CloudFileT | undefined
) {
	const report = d.report;
	const merge = d.kind === 'final' ? (report?.merge ?? null) : report;
	const walls = report?.walls;
	return {
		format: 1,
		name: d.name,
		cave: d.cave ?? null,
		notes: d.notes ?? null,
		info: d.info ? toCloud(d.info) : undefined, // the Info tab's, as saved
		points: m.points,
		smallPoints: m.smallPoints,
		spacing: m.spacing,
		view: m.view,
		mesh: m.mesh,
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

// A camera to the millimetre: the document keeps no more than the view needs.
const mm = (v: number) => Math.round(v * 1000) / 1000;
export const storedCamera = (c: CameraT): CameraT => ({
	position: c.position.map(mm) as CameraT['position'],
	target: c.target.map(mm) as CameraT['target'],
	projection: c.projection,
	height: mm(c.height)
});
