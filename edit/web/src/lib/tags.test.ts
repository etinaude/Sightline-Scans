import { describe, expect, test } from 'bun:test';
import {
	knownTags,
	offeredTags,
	SCAN_TYPES,
	sortTags,
	TAG_GROUPS,
	TAGS,
	toggleTag
} from './tags.ts';

describe('tags', () => {
	test('ids are unique slugs, and each tag has a label, a tip and an icon', () => {
		const ids = TAGS.map((t) => t.id);
		expect(new Set(ids).size).toBe(ids.length);
		expect(TAGS.length).toBeGreaterThanOrEqual(10);
		for (const t of TAGS) {
			expect(t.id).toMatch(/^[a-z0-9][a-z0-9-]{0,31}$/); // as the server checks them
			expect(t.label && t.tip && t.icon).toBeTruthy();
			expect(t.icon).toMatch(/^M[\d\s.,MmLlHhVvCcSsQqTtAaZz-]+$/);
		}
	});

	test('each in a group shown, and each group with tags; what was scanned first', () => {
		const groups = TAG_GROUPS.map((g) => g.id);
		for (const t of TAGS) expect(groups).toContain(t.group);
		for (const g of groups) expect(TAGS.some((t) => t.group === g)).toBe(true);
		expect(groups[0]).toBe('type');
		expect(SCAN_TYPES.map((t) => t.id)).toEqual(
			expect.arrayContaining(['cave', 'building', 'outdoors'])
		);
	});

	test('sorted in the list order, unknown ones kept at the end', () => {
		expect(sortTags(['starter', 'zzz', 'wet', 'zzz'])).toEqual(['wet', 'starter', 'zzz']);
		expect(knownTags(['starter', 'zzz', 'wet']).map((t) => t.id)).toEqual(['wet', 'starter']);
	});
});

describe('choosing tags', () => {
	test('a scan has one type, and any number of other tags', () => {
		expect(toggleTag(['wet'], 'cave')).toEqual(['cave', 'wet']);
		expect(toggleTag(['cave', 'wet'], 'building')).toEqual(['building', 'wet']);
		expect(toggleTag(['building', 'wet'], 'building')).toEqual(['wet']);
		expect(toggleTag(['building', 'wet'], 'historic')).toEqual(['building', 'historic', 'wet']);
	});

	test('each type is offered the tags about it, and any it has already', () => {
		const offered = (...on: string[]) => offeredTags(on).map((t) => t.id);
		expect(offered()).toHaveLength(TAGS.length);
		expect(offered('cave')).toEqual(expect.arrayContaining(['crawls', 'squeeze', 'starter']));
		expect(offered('cave')).not.toContain('castle');
		expect(offered('mine')).toContain('squeeze');
		expect(offered('building')).toEqual(expect.arrayContaining(['castle', 'park', 'wet']));
		expect(offered('building')).not.toContain('crawls');
		expect(offered('building')).not.toContain('squeeze');
		expect(offered('outdoors')).toContain('woodland');
		expect(offered('outdoors')).not.toContain('floors');
		expect(offered('building', 'crawls')).toContain('crawls');
	});
});
