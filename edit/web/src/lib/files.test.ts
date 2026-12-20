import { describe, expect, test } from 'bun:test';
import { disposition, fmtSize, withPaths, type FoundT } from './files.ts';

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

	test('names that are not plain ASCII get a safe fallback and the exact name', () => {
		const d = disposition('Jama "Črna" (small)', 'small.ply');
		expect(d).toContain('filename="Jama __rna_ (small).ply"');
		expect(d).toContain(`filename*=UTF-8''${encodeURIComponent('Jama "Črna" (small).ply')}`);
		expect(d.match(/"/g)?.length).toBe(2); // quotes in the name can't end the filename early
	});
});

test('fmtSize', () => {
	expect(fmtSize(0)).toBeString();
	expect(fmtSize(1536 * 1024)).toContain('MB');
});
