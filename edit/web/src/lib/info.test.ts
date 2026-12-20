import { describe, expect, test } from 'bun:test';
import {
	aboutText,
	afterSave,
	emptyInfo,
	fileName,
	fmtCoords,
	freeName,
	hasInfo,
	hasLocalInfo,
	hasOnlineInfo,
	knownTags,
	offeredTags,
	roughly,
	sameCloud,
	sortTags,
	TAG_GROUPS,
	TAGS,
	toCloud,
	toggleTag,
	typeOf,
	SCAN_TYPES,
	type InfoT
} from './info.ts';
import type { CloudScanT, ScanDetailT } from './types/types.ts';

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

describe('online info', () => {
	const info = (over: Partial<InfoT> = {}): InfoT => ({
		...emptyInfo(),
		description: ' A wet one ',
		tags: ['squeeze', 'wet'],
		entrance: { lat: 51.234567, lon: -2.345678, alt: 312 },
		...over
	});

	test('the entrance about a kilometre out by default', () => {
		expect(emptyInfo().entrance_online).toBe('approximate');
		expect(toCloud(info())).toEqual({
			description: 'A wet one',
			tags: ['wet', 'squeeze'],
			entrance: { lat: 51.23, lon: -2.35, alt: null },
			entranceApprox: true
		});
		expect(roughly({ lat: -0.004, lon: 179.996, alt: 5 })).toEqual({
			lat: -0,
			lon: 180,
			alt: null
		});
	});

	test('exactly, or not at all', () => {
		expect(toCloud(info({ entrance_online: 'exact' })).entrance).toEqual({
			lat: 51.234567,
			lon: -2.345678,
			alt: 312
		});
		const none = toCloud(info({ entrance_online: 'none' }));
		expect([none.entrance, none.entranceApprox]).toEqual([null, false]);
		expect(toCloud(info({ entrance: null })).entranceApprox).toBe(false);
	});

	test('compared by what they say', () => {
		expect(sameCloud(toCloud(info()), toCloud(info({ tags: ['wet', 'squeeze'] })))).toBe(true);
		expect(sameCloud(toCloud(info()), toCloud(info({ entrance_online: 'exact' })))).toBe(false);
		expect(sameCloud(undefined, toCloud(emptyInfo()))).toBe(true);
		expect(sameCloud(null, toCloud(info()))).toBe(false);
	});

	test('whether there is anything to show', () => {
		expect(hasInfo(null)).toBe(false);
		expect(hasInfo(toCloud(emptyInfo()))).toBe(false);
		expect(hasInfo(toCloud(emptyInfo()), true)).toBe(true);
		expect(hasInfo({ description: '', tags: ['not-a-tag'], entrance: null })).toBe(false);
		expect(hasInfo({ description: '', tags: ['bats'], entrance: null })).toBe(true);
	});

	test('formats coordinates', () => {
		expect(fmtCoords({ lat: 51.2, lon: -2.3456789 })).toBe('51.20000, -2.34568');
	});
});

describe('whether the Info tab has anything', () => {
	const none = { description: '', tags: [], entrance: null };
	const online = (over: Partial<CloudScanT> = {}) =>
		({ info: none, notes: '', attachments: null, files: {}, ...over }) as CloudScanT;
	const local = (over: Partial<ScanDetailT> = {}) =>
		({ info: none, notes: '', info_photo: null, info_files: [], ...over }) as ScanDetailT;

	test('online: the Info, the entrance photo, the notes or a file', () => {
		expect(hasOnlineInfo(online())).toBe(false);
		expect(hasOnlineInfo(online({ info: null }))).toBe(false);
		expect(hasOnlineInfo(online({ notes: 'Wet' }))).toBe(true);
		expect(hasOnlineInfo(online({ attachments: [] }))).toBe(false);
		const f = { name: 'a.pdf', size: 1, contentType: '', path: '', url: '' };
		expect(hasOnlineInfo(online({ attachments: [f] }))).toBe(true);
		expect(hasOnlineInfo(online({ files: { entrance: f } as CloudScanT['files'] }))).toBe(true);
		expect(hasOnlineInfo(online({ info: { ...none, tags: ['bats'] } }))).toBe(true);
	});

	test('here: the Info, its photo, the notes or a file', () => {
		expect(hasLocalInfo(local())).toBe(false);
		expect(hasLocalInfo(local({ notes: 'Wet' }))).toBe(true);
		const f = { name: 'a.pdf', size: 1, modified: 0 };
		expect(hasLocalInfo(local({ info_photo: { ...f, name: 'photo.jpg' } }))).toBe(true);
		expect(hasLocalInfo(local({ info_files: [f] }))).toBe(true);
	});
});

describe('files added to the Info', () => {
	test('names any system can save, as info.py checks them', () => {
		expect(fileName('Survey 2026.pdf')).toBe('Survey 2026.pdf');
		expect(fileName('a/b\\c:d?.txt')).toBe('a_b_c_d_.txt');
		expect(fileName('.hidden')).toBe('hidden');
		expect(fileName('notes. ')).toBe('notes');
		expect(fileName('...')).toBe('file');
		expect(fileName('con.txt')).toBe('_con.txt');
		expect(fileName('Con')).toBe('_Con');
		expect(fileName('console.txt')).toBe('console.txt');
		expect(fileName('Cafe\u0301.txt')).toBe('Caf\u00e9.txt'); // as one character
	});

	test('a long name is cut from its end, keeping the extension', () => {
		const long = fileName(`${'x'.repeat(200)}.pdf`);
		expect([...long].length).toBe(120);
		expect(long).toEndWith('x.pdf');
		expect([...fileName('🦇'.repeat(130))].length).toBe(120); // characters, not UTF-16 units
	});

	test('a name taken already gets a number, ignoring case', () => {
		expect(freeName('a.pdf', [])).toBe('a.pdf');
		expect(freeName('a.pdf', ['A.PDF'])).toBe('a (2).pdf');
		expect(freeName('a.pdf', ['a.pdf', 'a (2).pdf'])).toBe('a (3).pdf');
		expect(freeName('notes', ['notes'])).toBe('notes (2)');
		const long = `${'x'.repeat(116)}.pdf`;
		const next = freeName(long, [long]);
		expect(next).toEndWith(' (2).pdf');
		expect([...next].length).toBeLessThanOrEqual(120);
	});

	test('what a file is, for Storage', () => {
		expect(typeOf('Survey.PDF')).toBe('application/pdf');
		expect(typeOf('a.tar.gz')).toBe('application/octet-stream');
		expect(typeOf('README')).toBe('application/octet-stream');
	});
});

test('the description and the notes read as one text', () => {
	expect(aboutText(' Shakehole by the wall. ', ' Trip 4, wet. ')).toBe(
		'Shakehole by the wall.\n\nTrip 4, wet.'
	);
	expect(aboutText('', 'Trip 4, wet.')).toBe('Trip 4, wet.');
	expect(aboutText('Shakehole.', null)).toBe('Shakehole.');
	expect(aboutText(undefined, '  ')).toBe('');
});

describe('the Info form after a save', () => {
	const a = new File(['aaaa'], 'a.pdf');
	const b = new File(['bb'], 'b.pdf');
	const c = new File(['c'], 'c.pdf');
	const form = [
		{ name: 'old.pdf', size: 9 },
		{ name: 'a.pdf', size: 4, file: a },
		{ name: 'b.pdf', size: 2, file: b },
		{ name: 'c.pdf', size: 1, file: c } // added while it saved
	];

	test('cut short: what the server has is saved, the rest still to send', () => {
		const saved = [
			{ name: 'old.pdf', size: 9 },
			{ name: 'a.pdf', size: 4 }
		];
		expect(afterSave(form, new Set([a, b]), saved)).toEqual([
			{ name: 'old.pdf', size: 9 },
			{ name: 'a.pdf', size: 4 },
			{ name: 'b.pdf', size: 2, file: b },
			{ name: 'c.pdf', size: 1, file: c }
		]);
	});

	test('a file the server has at another size, or that was not sent, stays to send', () => {
		const saved = [
			{ name: 'a.pdf', size: 3 },
			{ name: 'c.pdf', size: 1 }
		];
		expect(afterSave(form, new Set([a, b]), saved)).toEqual(form);
	});
});
