import { describe, expect, test } from 'bun:test';
import { assignSlugs, chooseSlug, slugify, SLUG, type SluggableT } from './slug.ts';

const scan = (id: string, name: string, createdAt: number, more: Partial<SluggableT> = {}) => ({
	id,
	name,
	createdAt,
	public: true,
	...more
});

describe('slugify', () => {
	test('words for a link', () => {
		expect(slugify('Somerset House')).toBe('somerset-house');
		expect(slugify("  Joe's Cave (upper) ")).toBe('joes-cave-upper');
		expect(slugify('Grotte de Lascaux, Montignac')).toBe('grotte-de-lascaux-montignac');
		expect(slugify('Ōkūrā Cavé')).toBe('okura-cave');
	});

	test('never empty, never too long, always a valid slug', () => {
		expect(slugify('洞窟')).toBe('scan');
		expect(slugify('---')).toBe('scan');
		const long = slugify('a very long cave name '.repeat(10));
		expect(long.length).toBeLessThanOrEqual(60);
		expect(long).toMatch(SLUG);
	});
});

describe('assignSlugs', () => {
	test('repeated names numbered, oldest first, public before hidden', () => {
		const slugs = assignSlugs([
			scan('c', 'Cave', 30),
			scan('h', 'Cave', 5, { public: false }),
			scan('a', 'Cave', 10),
			scan('b', 'Other', 20)
		]);
		expect(Object.fromEntries(slugs)).toEqual({ a: 'cave', c: 'cave-2', h: 'cave-3', b: 'other' });
	});

	test('stored slugs stand; the rest numbered past them', () => {
		const slugs = assignSlugs([scan('a', 'Cave', 10), scan('b', 'Cave', 20, { slug: 'cave' })]);
		expect(slugs.get('b')).toBe('cave');
		expect(slugs.get('a')).toBe('cave-2');
	});

	test('the same whatever order the scans come in', () => {
		const list = [scan('x', 'Cave', 0), scan('y', 'Cave', 0), scan('z', 'Cave 2', 0)];
		const one = assignSlugs(list);
		expect(Object.fromEntries(assignSlugs([...list].reverse()))).toEqual(Object.fromEntries(one));
		expect(new Set(one.values()).size).toBe(3);
	});
});

describe('chooseSlug', () => {
	const list = [scan('a', 'Cave', 10), scan('b', 'Cave', 20)];

	test('a new scan gets a free one', () => {
		expect(chooseSlug(null, 'Cave', list)).toBe('cave-3');
		expect(chooseSlug(null, 'New', list)).toBe('new');
	});

	test('republished under the same name keeps its slug', () => {
		expect(chooseSlug('b', 'Cave', list)).toBe('cave-2');
	});

	test('renamed gets a new one, and may take the plain name', () => {
		expect(chooseSlug('b', 'Pit', list)).toBe('pit');
		expect(chooseSlug('a', 'Cave', [scan('a', 'Old', 10), scan('b', 'Cave', 20)])).toBe('cave-2');
	});
});

describe('a long name', () => {
	const name = 'a very long cave name '.repeat(10);

	test('numbered, still within the limit', () => {
		const second = assignSlugs([scan('a', name, 10), scan('b', name, 20)]).get('b')!;
		expect(second.length).toBeLessThanOrEqual(60);
		expect(second).toMatch(SLUG);
		expect(second).toEndWith('-2');
	});

	test('republished under the same name keeps its numbered slug', () => {
		const three = [scan('a', name, 1), scan('x', name, 2), scan('b', name, 3)];
		const third = assignSlugs(three).get('b')!;
		const list = [scan('a', name, 1), scan('b', name, 3, { slug: third })];
		expect(chooseSlug('b', name, list)).toBe(third);
	});
});
