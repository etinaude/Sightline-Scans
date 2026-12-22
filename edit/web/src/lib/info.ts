// A scan's Info tab: the place (the scan's name too; `cave` in the data, from when every scan was of
// one) and notes, and about the place (where it or its entrance is, a photo of it, a description,
// tags such as what it is, wet or tight, and files added to it). The editor keeps it in the scan's
// folder (info.json, the photos and attachments/, written by server.py); publishing puts it in the
// scan's document (name, cave, notes, `info`, the photos as files.entrance and files.cover, and the
// files as `attachments`). This module is shared by the editor and the website.
import { cleanName, extOf, unreserved } from '#lib/files.ts';
import { knownTags, sortTags } from '#lib/tags.ts';
import type { CloudScanT, ScanDetailT } from '#lib/types/types.ts';

// WGS84 degrees, and metres above sea level when known.
export type EntranceT = { lat: number; lon: number; alt: number | null };

// How the entrance goes online: exactly, rounded to about a kilometre, or not at all (it's always
// kept exactly on this computer). About a kilometre unless chosen otherwise: cave locations can
// be sensitive (conservation, landowners), and an exact pin is easy to publish by mistake.
export type ShareT = 'exact' | 'approximate' | 'none';
const DEFAULT_SHARE: ShareT = 'approximate';

// info.json in a scan's folder, as the server reads it. A detail it doesn't set (cave, notes) is
// null, and the scan's save gives it instead.
export type InfoT = {
	cave: string | null;
	notes: string | null;
	description: string;
	tags: string[];
	entrance: EntranceT | null;
	photo: string | null; // a file in the same folder: entrance.webp (entrance.jpg from some browsers)
	entrance_online: ShareT;
	cover: string | null; // likewise: cover.webp or cover.jpg
};

// The Info's photos, kept in the scan's folder and published with it: the entrance's (the Info
// tab), and the cover (the Publish page), shown on the scan's card in place of its picture. `key`
// names its file in info.json and is its path on the local server (library/{id}/info/{key});
// `local` is its file in the scan's details, and `online` its key in a published scan's files.
export const INFO_PHOTOS = [
	{ key: 'photo', local: 'info_photo', online: 'entrance', label: 'Photo of the place' },
	{ key: 'cover', local: 'info_cover', online: 'cover', label: 'Cover photo' }
] as const;

// The scan document's `info` online (missing on scans published before it).
export type CloudInfoT = {
	description: string;
	tags: string[];
	entrance: EntranceT | null; // as published: rounded, or null, as the owner chose
	entranceApprox?: boolean; // rounded to about a kilometre
};

export const emptyInfo = (): InfoT => ({
	cave: null,
	notes: null,
	description: '',
	tags: [],
	entrance: null,
	photo: null,
	entrance_online: DEFAULT_SHARE,
	cover: null
});

// The Info's one text, its description, with the scan's notes after it. A scan's notes come from
// its save (and edits), and the description from the Info; they say the same kind of thing, so
// they're shown and edited as one, and saving the Info puts both in the description.
export const aboutText = (
	description: string | null | undefined,
	notes: string | null | undefined
) => [description?.trim(), notes?.trim()].filter(Boolean).join('\n\n');

// Whether there's anything to show: the info, a photo, or `more` (notes, or files added).
export function hasInfo(
	info: Pick<CloudInfoT, 'description' | 'tags' | 'entrance'> | null | undefined,
	photo = false,
	more = false
) {
	return Boolean(
		photo || more || info?.description?.trim() || knownTags(info?.tags).length || info?.entrance
	);
}

// Whether a published scan's Info tab has anything to show, or a local scan's.
export const hasOnlineInfo = (s: Pick<CloudScanT, 'info' | 'notes' | 'attachments' | 'files'>) =>
	hasInfo(s.info, Boolean(s.files.entrance), Boolean(s.notes || s.attachments?.length));

export const hasLocalInfo = (
	s: Pick<ScanDetailT, 'info' | 'notes' | 'info_photo' | 'info_files'>
) => hasInfo(s.info, Boolean(s.info_photo), Boolean(s.notes || s.info_files.length));

export const FILE_MAX = 500 * 2 ** 20; // bytes in one file, as server.py takes (info.py)
export const MAX_FILES = 100;
const NAME_MAX = 120;

// A name every system can save a file under, as server.py checks them (info.py's file_name): no
// path or reserved characters, not hidden, no dots or spaces at the end, at most 120 characters
// (the end cut from the name, keeping its extension).
export function fileName(name: string): string {
	let s = cleanName(name);
	const chars = [...s];
	if (chars.length > NAME_MAX) {
		const dot = s.lastIndexOf('.');
		const ext = dot > 0 && s.length - dot <= 12 ? [...s.slice(dot)] : [];
		s = [...chars.slice(0, NAME_MAX - ext.length), ...ext].join('').replace(/[. ]+$/, '');
	}
	if (!s) return 'file';
	const safe = unreserved(s);
	return safe === s ? s : safe.slice(0, NAME_MAX);
}

// The name, or "name (2).ext" and so on when one of `taken` has it already (ignoring case, as
// some systems do).
export function freeName(name: string, taken: readonly string[]): string {
	const has = new Set(taken.map((t) => t.toLowerCase()));
	if (!has.has(name.toLowerCase())) return name;
	const dot = name.lastIndexOf('.');
	const [stem, ext] = dot > 0 ? [name.slice(0, dot), name.slice(dot)] : [name, ''];
	for (let i = 2; ; i++) {
		const next = fileName(`${stem.slice(0, NAME_MAX - ext.length - 6)} (${i})${ext}`);
		if (!has.has(next.toLowerCase())) return next;
	}
}

// A file in the Info form: one saved already, or one added (`file`, not yet saved).
export type FormFileT = { name: string; size: number; file?: File };

// The form's files after a save that sent `sent`, whole or in part: each the server now has
// (`saved`, by name and size) is saved, so saving again doesn't send it twice.
export const afterSave = (
	files: readonly FormFileT[],
	sent: ReadonlySet<File>,
	saved: readonly { name: string; size: number }[]
): FormFileT[] =>
	files.map((f) =>
		f.file && sent.has(f.file) && saved.some((s) => s.name === f.name && s.size === f.size)
			? { name: f.name, size: f.size }
			: f
	);

const TYPES: Record<string, string> = {
	'.pdf': 'application/pdf',
	'.txt': 'text/plain',
	'.csv': 'text/csv',
	'.json': 'application/json',
	'.jpg': 'image/jpeg',
	'.jpeg': 'image/jpeg',
	'.png': 'image/png',
	'.webp': 'image/webp',
	'.zip': 'application/zip'
};

// What a file is, for Storage (the rest is just bytes): it's always downloaded, never shown.
export const typeOf = (name: string) => TYPES[extOf(name)] ?? 'application/octet-stream';

// About a kilometre: 0.01° is 1.1 km north to south, and less east to west away from the equator.
export const roughly = (e: EntranceT): EntranceT => ({
	lat: Math.round(e.lat * 100) / 100,
	lon: Math.round(e.lon * 100) / 100,
	alt: null
});

// What the scan's document holds of a scan's info, with the entrance as the owner chose to share it.
export function toCloud(info: InfoT): CloudInfoT {
	const e = info.entrance;
	const share = e ? info.entrance_online : 'none';
	return {
		description: info.description.trim(),
		tags: sortTags(info.tags),
		entrance: !e || share === 'none' ? null : share === 'exact' ? { ...e } : roughly(e),
		entranceApprox: share === 'approximate'
	};
}

// Whether two online infos say the same.
export function sameCloud(a: CloudInfoT | null | undefined, b: CloudInfoT | null | undefined) {
	const norm = (i: CloudInfoT | null | undefined) =>
		JSON.stringify(
			i && hasInfo(i)
				? [
						i.description.trim(),
						sortTags(i.tags),
						i.entrance && [i.entrance.lat, i.entrance.lon, i.entrance.alt ?? null],
						Boolean(i.entrance && i.entranceApprox)
					]
				: null
		);
	return norm(a) === norm(b);
}

// "51.23456, -2.34567": five places is about a metre (two for a rounded position).
export const fmtCoords = (e: { lat: number; lon: number }, places = 5) =>
	`${e.lat.toFixed(places)}, ${e.lon.toFixed(places)}`;

// A link to the position on OpenStreetMap.
export const osmLink = (e: { lat: number; lon: number }, zoom = 15) =>
	`https://www.openstreetmap.org/?mlat=${e.lat}&mlon=${e.lon}#map=${zoom}/${e.lat}/${e.lon}`;
