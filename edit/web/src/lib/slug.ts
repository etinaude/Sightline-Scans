// A published scan's address on the website, /scans/<slug>: its name made into a word for links
// ("Somerset House" → somerset-house), numbered -2, -3… where names repeat. Shared by the app and
// the website's link previews (functions/), which must agree on which scan an address is.
//
// A scan keeps the slug stored on its document (given when it's published or its info updated).
// One published before slugs, not given one yet, has one worked out here from every scan's name
// and age, the same way wherever it's worked out: public scans first (visitors and the previews
// see only those, so theirs come out the same for the owner, who sees the hidden ones too), oldest
// first.

// Only what a scan's slug is worked out from.
export type SluggableT = {
	id: string;
	name: string;
	slug?: string | null;
	public: boolean;
	createdAt: number; // ms since 1970; 0 if unknown
};

// What a stored slug must look like (the Firestore rules check the same).
export const SLUG = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;
const MAX = 60;

export function slugify(name: string): string {
	const words = name
		.normalize('NFKD')
		.replace(/[̀-ͯ]/g, '') // the accents NFKD split off: é → e
		.toLowerCase()
		.replace(/['’]/g, '') // "Joe's" → joes, not joe-s
		.replace(/[^a-z0-9]+/g, '-')
		.replace(/^-+|-+$/g, '');
	return words.slice(0, MAX).replace(/-+$/, '') || 'scan';
}

// The slug numbered n, its words cut short to keep within MAX.
function numbered(base: string, n: number | string) {
	const end = `-${n}`;
	return base.slice(0, MAX - end.length).replace(/-+$/, '') + end;
}

// The name's slug, numbered past those taken.
export function freeSlug(name: string, taken: Set<string>): string {
	const base = slugify(name);
	if (!taken.has(base)) return base;
	for (let n = 2; ; n++) if (!taken.has(numbered(base, n))) return numbered(base, n);
}

// Whether a slug is the name's, numbered or not: a renamed scan needs a new one.
function fitsName(slug: string, name: string) {
	const base = slugify(name);
	const n = /-(\d+)$/.exec(slug)?.[1];
	return slug === base || (n !== undefined && slug === numbered(base, n));
}

// Every scan's slug, by its id. A stored slug stands (the first, in this order, should two scans
// have the same); the rest are given theirs in turn.
export function assignSlugs(scans: SluggableT[]): Map<string, string> {
	const order = [...scans].sort(
		(a, b) =>
			Number(b.public) - Number(a.public) ||
			a.createdAt - b.createdAt ||
			(a.id < b.id ? -1 : a.id > b.id ? 1 : 0)
	);
	const out = new Map<string, string>();
	const taken = new Set<string>();
	for (const s of order)
		if (s.slug && SLUG.test(s.slug) && !taken.has(s.slug)) {
			out.set(s.id, s.slug);
			taken.add(s.slug);
		}
	for (const s of order)
		if (!out.has(s.id)) {
			const slug = freeSlug(s.name, taken);
			out.set(s.id, slug);
			taken.add(slug);
		}
	return out;
}

// The slug to store for a scan being published (id null: a new one) or updated under `name`: the
// one it has, so links to it keep working, unless it was renamed; else one no other scan has.
export function chooseSlug(id: string | null, name: string, scans: SluggableT[]): string {
	const all = assignSlugs(scans);
	const mine = id ? all.get(id) : undefined;
	if (mine && fitsName(mine, name)) return mine;
	all.delete(id ?? '');
	return freeSlug(name, new Set(all.values()));
}
