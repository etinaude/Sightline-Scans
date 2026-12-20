import { describe, expect, test } from 'bun:test';
import {
	fromQuery,
	matcher,
	sorter,
	tagCounts,
	toQuery,
	type LookT,
	type ScanTextT
} from './scanlist.ts';

const scan = (text: string, ...tags: string[]): ScanTextT => ({ texts: [text, null], tags });
const SCANS = [
	scan('Škocjan, a river cave', 'cave', 'wet'),
	scan('Dan yr Ogof', 'cave', 'wet', 'show-cave'),
	scan('Slate workings', 'mine', 'loose'),
	scan('Somerset House', 'building', 'historic', 'show-cave'),
	scan('Not tagged')
];
const look = (search = '', ...tags: string[]): LookT => ({ search, tags });
const found = (l: LookT) => SCANS.filter(matcher(l)).map((s) => s.texts[0]!.split(/[ ,]/)[0]);

describe('searching and filtering', () => {
	test('every word, in any order, ignoring case and accents', () => {
		expect(found(look())).toHaveLength(5);
		expect(found(look('  CAVE skocjan '))).toEqual(['Škocjan']);
		expect(found(look('škocjan'))).toEqual(['Škocjan']);
		expect(found(look('somerset cave'))).toEqual([]);
	});

	test('any of the types, and all of the other tags', () => {
		expect(found(look('', 'cave', 'mine'))).toEqual(['Škocjan', 'Dan', 'Slate']);
		expect(found(look('', 'wet', 'show-cave'))).toEqual(['Dan']);
		expect(found(look('', 'cave', 'building', 'show-cave'))).toEqual(['Dan', 'Somerset']);
		expect(found(look('river', 'cave', 'wet'))).toEqual(['Škocjan']);
	});
});

describe('how many scans each tag would show', () => {
	test('narrowed by the search and the tags, but a type not by the other types', () => {
		const all = tagCounts(SCANS, look());
		expect([all.get('cave'), all.get('wet'), all.get('show-cave')]).toEqual([2, 2, 2]);
		const caves = tagCounts(SCANS, look('', 'cave'));
		expect([caves.get('building'), caves.get('show-cave')]).toEqual([1, 1]);
		expect(caves.has('historic')).toBe(false);
		const open = tagCounts(SCANS, look('', 'show-cave'));
		expect([open.get('cave'), open.get('building'), open.has('mine')]).toEqual([1, 1, false]);
	});

	test('a tag twice on a scan counts once', () => {
		expect(tagCounts([scan('', 'wet', 'wet')], look()).get('wet')).toBe(1);
	});
});

describe('the address', () => {
	test('says only what was chosen', () => {
		expect(toQuery(look('  '), 'newest')).toBe('');
		expect(toQuery(look(' big river ', 'cave', 'wet'), 'name')).toBe(
			'?q=big+river&tags=cave,wet&sort=name'
		);
	});

	test('reads back as it was', () => {
		const read = (q: string) => fromQuery(new URLSearchParams(q));
		const l = look('Ogof & "river", 50%', 'cave', 'wet');
		expect(read(toQuery(l, 'points'))).toEqual({ ...l, sort: 'points' });
		expect(read('')).toBeNull();
		expect(read('?utm_source=x')).toBeNull();
		expect(read('?tags=wet,nope,,wet&sort=worst')).toEqual({
			search: '',
			tags: ['wet'],
			sort: 'newest'
		});
	});
});

test('sorted by name with numbers in order', () => {
	const names = ['Room 10', 'Room 2', 'Attic'].map((name) => ({ name }));
	const zero = () => 0;
	names.sort(sorter('name', { time: zero, points: zero }));
	expect(names.map((n) => n.name)).toEqual(['Attic', 'Room 2', 'Room 10']);
});
