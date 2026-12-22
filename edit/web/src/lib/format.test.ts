import { describe, expect, test } from 'bun:test';
import {
	countText,
	fmtSize,
	localTime,
	plural,
	pointsText,
	savedDate,
	savedText
} from './format.ts';

test('sizes: kB (at least 1), MB and GB to one place', () => {
	expect(fmtSize(400)).toBe('1 kB');
	expect(fmtSize(48_200)).toBe('48 kB');
	expect(fmtSize(1536 * 1024)).toBe('1.6 MB');
	expect(fmtSize(2.54e9)).toBe('2.5 GB');
});

test('counts, and words for one or more', () => {
	expect(countText(13_131)).toBe((13_131).toLocaleString());
	expect(countText(1_840_000)).toBe('1.8 M');
	expect(pointsText(1_234_567)).toBe('1.2 M points');
	expect(plural(1, 'photo', 'a photo')).toBe('a photo');
	expect(plural(3, 'photo', 'a photo')).toBe('3 photos');
	expect(plural(1, 'scan')).toBe('1 scan');
	expect(plural(0, 'scan')).toBe('0 scans');
});

describe('times', () => {
	test('local, to the minute', () => {
		expect(localTime(new Date(2026, 11, 5, 4, 3, 59))).toBe('2026-12-05 04:03');
		expect(savedText('2026-12-05T14:03:12')).toBe('2026-12-05 14:03');
	});

	test('when a scan was saved, else published', () => {
		const createdAt = new Date('2026-12-06T09:00:00Z');
		expect(savedDate({ savedAt: '2026-12-05 14:03:12', createdAt })).toEqual(
			new Date(2026, 11, 5, 14, 3, 12)
		);
		expect(savedDate({ savedAt: 'garbled', createdAt })).toBe(createdAt);
		expect(savedDate({ savedAt: null, createdAt: null })).toBeNull();
	});
});
