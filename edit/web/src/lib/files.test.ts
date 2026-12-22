import { describe, expect, test } from 'bun:test';
import {
	CLOUD_TYPES,
	countText,
	disposition,
	fmtSize,
	localTime,
	plural,
	pointsText,
	saveAs,
	savedDate,
	savedText,
	takeFiles,
	withPaths,
	type FoundT
} from './files.ts';

describe('files chosen in a file input', () => {
	// As a browser's: clearing it empties its list.
	const input = (chosen: File[]) => {
		let files: File[] = chosen;
		return {
			get files() {
				return files as unknown as FileList;
			},
			get value() {
				return files.length ? `C:\\fakepath\\${files[0].name}` : '';
			},
			set value(v: string) {
				if (v === '') files = [];
			}
		};
	};

	test('are taken, and the input cleared so the same file can be chosen again', () => {
		const photos = [new File(['a'], 'a.jpg'), new File(['b'], 'b.jpg')];
		const picker = input(photos);
		expect(takeFiles(picker)).toEqual(photos);
		expect(picker.value).toBe('');
		expect(takeFiles(input([]))).toEqual([]);
		expect(takeFiles({ files: null, value: '' })).toEqual([]);
	});
});

describe('dropped path files', () => {
	const found = (label: string, inFolder = false): FoundT => ({
		file: new File(['x'], label.split('/').pop()!),
		label,
		inFolder
	});

	test('go with the cloud of the same name beside them', () => {
		const out = withPaths([
			found('trip1/map.pcd', true),
			found('trip1/map.path.csv', true),
			found('trip2/map.pcd', true),
			found('cave.ply'),
			found('cave.path.csv')
		]);
		expect(out.map((f) => f.label)).toEqual(['trip1/map.pcd', 'trip2/map.pcd', 'cave.ply']);
		expect(out[0].path?.name).toBe('map.path.csv');
		expect(out[1].path).toBeUndefined();
		expect(out[2].path?.name).toBe('cave.path.csv');
	});

	test('without their cloud: skipped in a folder, else listed (and refused)', () => {
		const out = withPaths([found('trip3/map.path.csv', true), found('lone.path.csv')]);
		expect(out.map((f) => f.label)).toEqual(['lone.path.csv']);
	});
});

describe('disposition', () => {
	test('saves under the scan name, with the file type', () => {
		expect(disposition('Cave 1', 'raw.laz')).toBe(
			`attachment; filename="Cave 1.laz"; filename*=UTF-8''Cave%201.laz`
		);
	});

	test('keeps .bin.gz-style double extensions', () => {
		expect(disposition('a', 'view.bin.gz')).toStartWith('attachment; filename="a.bin.gz"');
	});

	test('a file with no extension adds none', () => {
		expect(disposition('Cave 1', 'README')).toStartWith('attachment; filename="Cave 1";');
	});

	test('names that are not plain ASCII get a safe fallback and the exact name', () => {
		const d = disposition('Jama "Črna" (small)', 'small.ply');
		expect(d).toContain('filename="Jama __rna_ (small).ply"');
		expect(d).toContain(`filename*=UTF-8''Jama%20%22%C4%8Crna%22%20%28small%29.ply`);
		expect(d.match(/"/g)?.length).toBe(2); // quotes in the name can't end the filename early
	});

	test("the exact name escapes what RFC 5987 doesn't allow: ' ( ) *", () => {
		expect(saveAs("Swildon's Hole (small)*.laz")).toEndWith(
			`filename*=UTF-8''Swildon%27s%20Hole%20%28small%29%2A.laz`
		);
	});
});

test('sizes: kB (at least 1), MB and GB to one place', () => {
	expect(fmtSize(400)).toBe('1 kB');
	expect(fmtSize(48_200)).toBe('48 kB');
	expect(fmtSize(1536 * 1024)).toBe('1.6 MB');
	expect(fmtSize(2.54e9)).toBe('2.5 GB');
});

test('the clouds the editor reads, for messages', () => {
	expect(CLOUD_TYPES).toBe('PCD, PLY, XYZ, XYZN, XYZRGB or PTS');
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
