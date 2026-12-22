// What the two lists of scans (this computer's and the online library's) share: searching,
// filtering by tag and sorting, and how that's written in the page's address.
import { isType, TAG_BY_ID } from '#lib/tags.ts';

export type SortT = 'newest' | 'oldest' | 'name' | 'points';

export const SORTS: { value: SortT; label: string }[] = [
	{ value: 'newest', label: 'Newest first' },
	{ value: 'oldest', label: 'Oldest first' },
	{ value: 'name', label: 'Name A–Z' },
	{ value: 'points', label: 'Most detailed' }
];

// What's looked for: the search's words, and the tags chosen (types among them).
export type LookT = { search: string; tags: readonly string[] };

// What a scan is searched and filtered by.
export type ScanTextT = { texts: (string | null | undefined)[]; tags: readonly string[] };

// Lower case without accents, so "skocjan" finds Škocjan.
const fold = (text: string) => text.normalize('NFD').replace(/\p{M}/gu, '').toLowerCase();

// Whether a scan has every word of the search and every tag chosen. A scan has only one type, so of
// the types chosen it has to be any.
export function matcher({ search, tags }: LookT) {
	const words = fold(search).split(/\s+/).filter(Boolean);
	const types = tags.filter(isType);
	const others = tags.filter((t) => !isType(t));
	return (s: ScanTextT) => {
		if (types.length && !types.some((t) => s.tags.includes(t))) return false;
		if (!others.every((t) => s.tags.includes(t))) return false;
		const text = fold(s.texts.join(' '));
		return words.every((w) => text.includes(w));
	};
}

// How many scans choosing each tag would show, along with what's looked for already: for a type,
// those of that type alone, as choosing another type adds its scans rather than narrowing.
export function tagCounts(scans: readonly ScanTextT[], look: LookT): Map<string, number> {
	const counts = new Map<string, number>();
	const add = (ids: readonly string[]) => {
		for (const id of new Set(ids)) counts.set(id, (counts.get(id) ?? 0) + 1);
	};
	const matches = matcher(look);
	// Not { ...look }: browse's fields are getters, which a spread leaves out.
	const anyType = matcher({ search: look.search, tags: look.tags.filter((t) => !isType(t)) });
	for (const s of scans) {
		if (matches(s)) add(s.tags.filter((t) => !isType(t)));
		if (anyType(s)) add(s.tags.filter(isType));
	}
	return counts;
}

// The address's query for a look and an order, such as "?q=river&tags=cave,wet&sort=name", and back.
export function toQuery({ search, tags }: LookT, sort: SortT): string {
	const q = new URLSearchParams();
	if (search.trim()) q.set('q', search.trim());
	if (tags.length) q.set('tags', tags.join(','));
	if (sort !== 'newest') q.set('sort', sort);
	const text = q.toString().replaceAll('%2C', ',');
	return text && `?${text}`;
}

// Null when the address says nothing of it.
export type QueryT = Pick<URLSearchParams, 'get' | 'has'>;
export function fromQuery(query: QueryT): (LookT & { sort: SortT }) | null {
	if (!['q', 'tags', 'sort'].some((k) => query.has(k))) return null;
	const ids = (query.get('tags') ?? '').split(',').filter((id) => TAG_BY_ID.has(id));
	return {
		search: query.get('q') ?? '',
		tags: [...new Set(ids)],
		sort: SORTS.find((s) => s.value === query.get('sort'))?.value ?? 'newest'
	};
}

type MeasuresT<T> = Record<'time' | 'points', (s: T) => number>;

export function sorter<T extends { name: string }>(sort: SortT, { time, points }: MeasuresT<T>) {
	const by: Record<SortT, (a: T, b: T) => number> = {
		newest: (a, b) => time(b) - time(a),
		oldest: (a, b) => time(a) - time(b),
		name: (a, b) => a.name.localeCompare(b.name, undefined, { numeric: true }),
		points: (a, b) => points(b) - points(a)
	};
	return by[sort];
}
