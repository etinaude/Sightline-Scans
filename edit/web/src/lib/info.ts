// A scan's Info tab: the place (the scan's name too; `cave` in the data, from when every scan was of
// one) and notes, and about the place (where it or its entrance is, a photo of it, a description,
// tags such as what it is, wet or tight, and files added to it). The editor keeps it in the scan's
// folder (info.json, the photos and attachments/, written by server.py); publishing puts it in the
// scan's document (name, cave, notes, `info`, the photos as files.entrance and files.cover, and the
// files as `attachments`). This module is shared by the editor and the website.
import type { CloudScanT, ScanDetailT } from '#lib/types/types.ts';

export type TagGroupT =
	'type' | 'place' | 'built' | 'outside' | 'cave' | 'hazard' | 'access' | 'good';

export type TagT = {
	id: string; // stored in info.json and online: never change one
	label: string;
	tip: string;
	group: TagGroupT;
	for?: readonly string[]; // the types it says something about, if not its group's
	icon: string; // SVG path data on a 24 × 24 grid, drawn as 1.8 px lines
};

const UNDERGROUND = ['cave', 'mine'];

// `for`: the types of scan its tags say something about (all when not given).
export const TAG_GROUPS: { id: TagGroupT; label: string; for?: readonly string[] }[] = [
	{ id: 'type', label: 'What was scanned' },
	{ id: 'place', label: 'The place' },
	{ id: 'built', label: 'Architecture', for: ['building', 'structure'] },
	{ id: 'outside', label: 'Setting', for: ['outdoors', 'building', 'structure'] },
	{ id: 'cave', label: 'Underground', for: UNDERGROUND },
	{ id: 'hazard', label: 'Hazards' },
	{ id: 'access', label: 'Access' },
	{ id: 'good', label: 'Good to know', for: UNDERGROUND }
];

// The tags, in the order they're shown. Ids are short slugs; a tag that later goes from this list
// stays in the data but isn't shown.
export const TAGS: TagT[] = [
	{
		id: 'cave',
		label: 'Cave',
		tip: 'A natural cave',
		group: 'type',
		icon: 'M2 20h20M3 20C3 10 7 4 12 4s9 6 9 16M8.5 20c0-4 1-7 3.5-7s3.5 3 3.5 7'
	},
	{
		id: 'mine',
		label: 'Mine or tunnel',
		tip: 'Dug by people: a mine, a tunnel or a cellar',
		group: 'type',
		icon: 'M4 20 15.5 8.5M8.5 5a12 12 0 0 1 10.5 10.5'
	},
	{
		id: 'building',
		label: 'Building',
		tip: 'A house, a church, a castle…: inside or out',
		group: 'type',
		icon: 'M2 21h20M4 21V9l8-6 8 6v12M9.5 21v-5.5h5V21M8 11.5h.1M12 11.5h.1M16 11.5h.1'
	},
	{
		id: 'structure',
		label: 'Structure',
		tip: 'A bridge, a dam, a tower or industrial plant',
		group: 'type',
		icon: 'M2 16h20M6 21V5M18 21V5M2 12c2.5 0 4-3 4-7 0 5 3 7.5 6 7.5s6-2.5 6-7.5c0 4 1.5 7 4 7'
	},
	{
		id: 'outdoors',
		label: 'Outdoors',
		tip: 'An outdoor space: a street, a garden, a quarry or woodland',
		group: 'type',
		icon: 'M2 21h20M8.5 21v-9M8.5 15.5a5 5 0 0 1-2-9.6 3.5 3.5 0 0 1 6.6.8 4.5 4.5 0 0 1-1.6 8.8ZM18 21v-3M15 18l3-7.5 3 7.5Z'
	},
	{
		id: 'object',
		label: 'Object',
		tip: 'One thing: a statue, a vehicle or a machine',
		group: 'type',
		icon: 'M12 3l8 4.5v9L12 21l-8-4.5v-9ZM4 7.5l8 4.5 8-4.5M12 12v9'
	},
	{
		id: 'interior',
		label: 'Interior',
		tip: 'The inside was scanned',
		group: 'place',
		icon: 'M3 21h18M5 21V4h9v17M14 6h5v15M11 12.5v.1'
	},
	{
		id: 'exterior',
		label: 'Exterior',
		tip: 'The outside was scanned',
		group: 'place',
		icon: 'M2 21h20M4 21V12l6-5 6 5v9M8 21v-5h4v5M17.5 5a2 2 0 1 0 4 0 2 2 0 1 0-4 0'
	},
	{
		id: 'historic',
		label: 'Historic',
		tip: 'Old, listed or a monument',
		group: 'place',
		icon: 'M4 21h16M6 18h12M7 9v9M12 9v9M17 9v9M4 9h16L12 3Z'
	},
	{
		id: 'ruin',
		label: 'Ruin',
		tip: 'Partly fallen or abandoned',
		group: 'place',
		icon: 'M2 21h20M4 21V8l3-2 1 4 3-1v12M14 21v-8l3 2 3-1v7'
	},
	{
		id: 'archaeology',
		label: 'Archaeology',
		tip: 'Bones or remains: leave them where they lie',
		group: 'place',
		icon: 'M8 8l8 8M8 8a2.2 2.2 0 1 0-3-1 2.2 2.2 0 1 0 1 3M16 16a2.2 2.2 0 1 0 3 1 2.2 2.2 0 1 0-1-3'
	},
	{
		id: 'show-cave',
		label: 'Open to visitors',
		tip: 'Open to the public, such as a museum, a park or a show cave',
		group: 'place',
		icon: 'M3 7h18v3.5a1.8 1.8 0 0 0 0 3.5v3H3v-3a1.8 1.8 0 0 0 0-3.5ZM14 7v10'
	},
	{
		id: 'religious',
		label: 'Church or temple',
		tip: 'A place of worship',
		group: 'built',
		icon: 'M12 2v4M10 4h4M5 21V11l7-5 7 5v10M2 21h20M10 21v-4a2 2 0 0 1 4 0v4'
	},
	{
		id: 'castle',
		label: 'Castle or fort',
		tip: 'Walls built to defend',
		group: 'built',
		icon: 'M4 21V5h3v3h3V5h4v3h3V5h3v16M2 21h20M10 21v-5a2 2 0 0 1 4 0v5'
	},
	{
		id: 'home',
		label: 'Home',
		tip: 'A house or a flat',
		group: 'built',
		icon: 'M3 11l9-7 9 7M5 9.5V21h14V9.5M10 21v-6h4v6'
	},
	{
		id: 'modern',
		label: 'Modern',
		tip: 'Built in the last few decades',
		group: 'built',
		icon: 'M7 21V3h10v18M2 21h20M10 7h4M10 11h4M10 15h4'
	},
	{
		id: 'industrial',
		label: 'Industrial',
		tip: 'A factory, a mill or a works',
		group: 'built',
		icon: 'M2 21h20M3 21V11l5 3v-3l5 3v-3l5 3V4h3v17'
	},
	{
		id: 'floors',
		label: 'Several floors',
		tip: 'More than one storey, with stairs between',
		group: 'built',
		icon: 'M3 21h4v-4h4v-4h4V9h4V5h2'
	},
	{
		id: 'park',
		label: 'Park or garden',
		tip: 'Lawns, beds and paths',
		group: 'outside',
		icon: 'M2 21h20M7 21v-4M7 17a4 4 0 1 1 0-8 4 4 0 0 1 0 8ZM16 21v-6M16 15a3 3 0 1 1 0-6 3 3 0 0 1 0 6Z'
	},
	{
		id: 'woodland',
		label: 'Woodland',
		tip: 'Among trees',
		group: 'outside',
		icon: 'M2 21h20M8 21v-3M4.5 18h7L8 8ZM16 21v-3M12.5 18h7L16 6Z'
	},
	{
		id: 'water',
		label: 'River or lake',
		tip: 'Beside or over water',
		group: 'outside',
		icon: 'M2 16q2.5-2 5 0t5 0 5 0 5 0M2 20q2.5-2 5 0t5 0 5 0 5 0M12 3s-3.5 4-3.5 6.5a3.5 3.5 0 0 0 7 0C15.5 7 12 3 12 3Z'
	},
	{
		id: 'coast',
		label: 'Coast',
		tip: 'By the sea',
		group: 'outside',
		icon: 'M2 17q2.5-2 5 0t5 0 5 0 5 0M2 21q2.5-2 5 0t5 0 5 0 5 0M8 13a4 4 0 0 1 8 0M12 5v2M6.3 7.3l1.4 1.4M17.7 7.3l-1.4 1.4'
	},
	{
		id: 'urban',
		label: 'Street or square',
		tip: 'In a town or a city',
		group: 'outside',
		icon: 'M2 21h20M4 21V10h6v11M14 21V5h6v16M6.5 13h1M6.5 17h1M16.5 8h1M16.5 12h1M16.5 16h1'
	},
	{
		id: 'rock',
		label: 'Rock or cliff',
		tip: 'A crag, an outcrop or a quarry face',
		group: 'outside',
		icon: 'M2 21h20M3 21l5-12 3 4 3-8 7 16M8 9l1.5 4'
	},
	{
		id: 'through-trip',
		label: 'Through trip',
		tip: 'Two or more entrances: in at one, out at another',
		group: 'cave',
		icon: 'M3 20v-9a9 9 0 0 1 18 0v9M6 16h11M14 13l3 3-3 3'
	},
	{
		id: 'chambers',
		label: 'Big chambers',
		tip: 'Large chambers or passages',
		group: 'cave',
		icon: 'M2 20h20M3 20C3 11 7 5 12 5s9 6 9 15M12 20v-3M12 15.2v.1'
	},
	{
		id: 'crawls',
		label: 'Crawls',
		tip: 'Low passages: on hands and knees, or flat out',
		group: 'cave',
		icon: 'M2 8q10 4 20 0M2 19h20M6 17l2.5-3h5l2.5 3M17.5 13v.1'
	},
	{
		id: 'sea-cave',
		label: 'Sea cave',
		tip: 'Cut by the sea: the tide decides when it can be entered',
		group: 'cave',
		icon: 'M4 16v-6a8 8 0 0 1 16 0v6M2 20q2.5-2 5 0t5 0 5 0 5 0'
	},
	{
		id: 'ice',
		label: 'Ice',
		tip: 'Ice inside, all year or in winter',
		group: 'cave',
		icon: 'M12 3v18M4.2 7.5l15.6 9M4.2 16.5l15.6-9M9.5 4.5 12 7l2.5-2.5M9.5 19.5 12 17l2.5 2.5'
	},
	{
		id: 'dig',
		label: 'Active dig',
		tip: 'Being dug to find more cave',
		group: 'cave',
		icon: 'M12 3v11M9 3h6M8 14h8v3a4 4 0 0 1-8 0Z'
	},
	{
		id: 'wet',
		label: 'Wet',
		tip: 'Water underfoot or a streamway: expect to get wet',
		group: 'hazard',
		icon: 'M3 7q3-3 6 0t6 0 6 0M3 12q3-3 6 0t6 0 6 0M3 17q3-3 6 0t6 0 6 0'
	},
	{
		id: 'sump',
		label: 'Sumps or swims',
		tip: 'Flooded passage: a duck, a swim or a sump to dive',
		group: 'hazard',
		for: UNDERGROUND,
		icon: 'M4 20v-8a8 8 0 0 1 16 0v8ZM4 14q2-2 4 0t4 0 4 0 4 0M4 17.5q2-2 4 0t4 0 4 0 4 0'
	},
	{
		id: 'flood',
		label: 'Flood risk',
		tip: 'Floods after rain: check the forecast before going in',
		group: 'hazard',
		icon: 'M7 14a3 3 0 0 1 0-6A5 5 0 0 1 17 9a2.5 2.5 0 0 1 0 5ZM8 17l-1 3M12 17l-1 3M16 17l-1 3'
	},
	{
		id: 'vertical',
		label: 'Vertical',
		tip: 'Drops that need a rope or a ladder',
		group: 'hazard',
		icon: 'M5 3h14M12 3v13M8.5 12.5 12 16l3.5-3.5M8 21h8'
	},
	{
		id: 'squeeze',
		label: 'Tight squeezes',
		tip: 'Constrictions that not everyone fits through',
		group: 'hazard',
		for: UNDERGROUND,
		icon: 'M4 3v18M20 3v18M7 12h4M9 9.5l2.5 2.5L9 14.5M17 12h-4M15 9.5 12.5 12l2.5 2.5'
	},
	{
		id: 'loose',
		label: 'Loose rock',
		tip: 'Unstable boulders or loose walls and roof',
		group: 'hazard',
		icon: 'M3 21h18M4 21l1.5-4.5 4-1.5 3 2.5.5 3.5M14 3.5l3.5-1L20 5l-1.5 3.5H15ZM16 12l2-.5 1 2-2 1Z'
	},
	{
		id: 'bad-air',
		label: 'Bad air',
		tip: 'Low oxygen or high carbon dioxide in places',
		group: 'hazard',
		icon: 'M3 9h10a3 3 0 1 0-3-3M3 13h15a3 3 0 1 1-3 3M3 17h6M4 3l16 18'
	},
	{
		id: 'private',
		label: 'Private land',
		tip: 'On private property: ask the landowner before going',
		group: 'access',
		icon: 'M5 20V8l1.5-2L8 8v12M11 20V8l1.5-2L14 8v12M17 20V8l1.5-2L20 8v12M3 11h18M3 16h18'
	},
	{
		id: 'gated',
		label: 'Gated',
		tip: 'Locked gate: a key or permit is needed',
		group: 'access',
		icon: 'M6 11h12a1 1 0 0 1 1 1v8a1 1 0 0 1-1 1H6a1 1 0 0 1-1-1v-8a1 1 0 0 1 1-1ZM8 11V8a4 4 0 0 1 8 0v3M12 15v2'
	},
	{
		id: 'bats',
		label: 'Bats',
		tip: 'Bats roost here: closed in some seasons, keep noise and lights down',
		group: 'access',
		icon:
			'M12 10 10.8 7.8l-.5 2.4C8 9.4 4.5 9.2 2 11c1.6 0 2.6.7 3 1.8 1-.6 2.2-.4 3 .4 1-.3 1.9.4 2.3 1.4L12 16.5' +
			'l1.7-1.9c.4-1 1.3-1.7 2.3-1.4.8-.8 2-1 3-.4.4-1.1 1.4-1.8 3-1.8-2.5-1.8-6-1.6-8.3-.8l-.5-2.4Z'
	},
	{
		id: 'remote',
		label: 'Long or remote',
		tip: 'A long walk in, or a long trip underground',
		group: 'access',
		icon: 'M12 3a9 9 0 1 0 0 18 9 9 0 0 0 0-18ZM12 7v5l3.5 2'
	},
	{
		id: 'step-free',
		label: 'Step-free',
		tip: 'Can be reached without steps: wheelchairs and buggies',
		group: 'access',
		icon: 'M11 3.5a1.5 1.5 0 1 0 0 .1M11 7v6h5l2 5M11 10h5M8.5 11a5 5 0 1 0 6.5 7'
	},
	{
		id: 'starter',
		label: 'Good starter cave',
		tip: 'Easy going: good for a first trip underground',
		group: 'good',
		icon: 'M12 21v-8M8 21h8M12 13C12 9 9.5 6.5 5 6.5c0 4 2.5 6.5 7 6.5ZM12 11c0-3 2-5.5 6.5-5.5 0 3.5-2.5 5.5-6.5 5.5Z'
	},
	{
		id: 'fragile',
		label: 'Fragile formations',
		tip: 'Delicate formations: keep to the path and touch nothing',
		group: 'good',
		icon: 'M3 3h18M6 3l1.5 6L9 3M11 3l1 9 1-9M16 3l1 4.5 1-4.5M3 21h18M10.5 21l1.5-5.5 1.5 5.5M17 21l1-3 1 3'
	}
];

export const TAG_BY_ID = new Map(TAGS.map((t) => [t.id, t]));

// The known tags among ids, in the list's order.
export const knownTags = (ids: readonly string[] | null | undefined) =>
	TAGS.filter((t) => ids?.includes(t.id));

// Say what was scanned, of which a scan has one.
export const SCAN_TYPES = TAGS.filter((t) => t.group === 'type');
export const isType = (id: string) => TAG_BY_ID.get(id)?.group === 'type';

// The tags with one turned on, or off if it was on already. A type takes the place of another.
export function toggleTag(ids: readonly string[], id: string): string[] {
	if (ids.includes(id)) return ids.filter((t) => t !== id);
	return sortTags([...(isType(id) ? ids.filter((t) => !isType(t)) : ids), id]);
}

const GROUP_FOR = new Map(TAG_GROUPS.map((g) => [g.id, g.for]));

// The tags to offer a scan that has these: those that say something about its type (all of them
// until it has one), and any it has already, so they can be turned off.
export function offeredTags(ids: readonly string[]): TagT[] {
	const type = ids.find(isType);
	return TAGS.filter((t) => {
		const types = t.for ?? GROUP_FOR.get(t.group);
		return !type || !types || types.includes(type) || ids.includes(t.id);
	});
}

// What a search looks through: the tags' names.
export const tagWords = (ids: readonly string[] | null | undefined) =>
	knownTags(ids).map((t) => t.label);

// Tags as stored: the known ones in the list's order, then any the list doesn't know (yet).
export const sortTags = (ids: readonly string[]) => [
	...knownTags(ids).map((t) => t.id),
	...ids.filter((id, i) => !TAG_BY_ID.has(id) && ids.indexOf(id) === i)
];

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
	let s = name
		.normalize('NFC')
		.replace(/[<>:"/\\|?*\u0000-\u001f\u007f]/g, '_')
		.replace(/^[. ]+|[. ]+$/g, '');
	const chars = [...s];
	if (chars.length > NAME_MAX) {
		const dot = s.lastIndexOf('.');
		const ext = dot > 0 && s.length - dot <= 12 ? [...s.slice(dot)] : [];
		s = [...chars.slice(0, NAME_MAX - ext.length), ...ext].join('').replace(/[. ]+$/, '');
	}
	if (!s) return 'file';
	return /^(con|prn|aux|nul|com\d|lpt\d)(\.|$)/i.test(s) ? `_${s}`.slice(0, NAME_MAX) : s;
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
export const typeOf = (name: string) =>
	TYPES[(name.match(/\.[^.]+$/)?.[0] ?? '').toLowerCase()] ?? 'application/octet-stream';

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
