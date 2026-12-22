import { expect, test } from 'bun:test';
import {
	PACKED,
	recordingKey,
	recordingsToSend,
	sameOnline,
	Sizes,
	uploadList,
	uploadText
} from './publish.ts';
import type { CloudFileT, CloudScanT, ManifestT, ScanDetailT } from './types/types.ts';

const online = (name: string, size: number): CloudFileT => ({
	name,
	size,
	contentType: 'application/octet-stream',
	path: `scans/abc/1/${name}`,
	url: `https://files.test/${name}`
});
const copy = (name: string, size: number) => ({ name, size, contentType: 'x', md5: name });

// Only what the upload list reads: the copies made, the Info's photos and files, and the
// markers' photos.
const manifest = {
	files: {
		thumb: copy('thumb.png', 10),
		view: copy('view.bin.gz', 20),
		mesh: null,
		small: copy('small.laz', 30),
		raw: copy('raw.laz', 40)
	}
} as unknown as ManifestT;
const detail = {
	info: { photo: 'entrance.webp', cover: null },
	info_photo: { name: 'entrance.webp', size: 5, modified: 1 },
	info_cover: { name: 'cover.webp', size: 6, modified: 1 }, // not in the Info: not sent
	info_files: [
		{ name: 'Survey.pdf', size: 7, modified: 1 },
		{ name: 'notes.txt', size: 8, modified: 1 }
	],
	marker_photos: [
		{ name: 'a1.webp', size: 3 },
		{ name: 'b2.jpg', size: 4 }
	]
} as unknown as ScanDetailT;
const recording = {
	id: '1765000000000000000',
	name: 'trip1',
	folder: 'trip1',
	duration_s: 60,
	files: [{ name: 'a.mcap', size: 1000 }]
};

test('a new scan: everything, small first, the recordings last at about PACKED', () => {
	expect(uploadList(detail, manifest, new Map(), [recording])).toEqual([
		{ key: 'thumb', name: 'thumb.png', size: 10 },
		{ key: 'view', name: 'view.bin.gz', size: 20 },
		{ key: 'small', name: 'small.laz', size: 30 },
		{ key: 'raw', name: 'raw.laz', size: 40 },
		{ key: 'entrance', name: 'entrance.webp', size: 5 },
		{ key: 'file:Survey.pdf:7', name: 'Survey.pdf', size: 7 },
		{ key: 'file:notes.txt:8', name: 'notes.txt', size: 8 },
		{ key: 'photo:a1.webp', name: 'a1.webp', size: 3 },
		{ key: 'photo:b2.jpg', name: 'b2.jpg', size: 4 },
		{ key: `rec:${recording.id}`, name: 'trip1', size: 1000 * PACKED }
	]);
});

test('published before: what is online the same, by name and size, stays', () => {
	const existing = {
		files: { entrance: online('entrance.webp', 5), cover: online('cover.webp', 99) },
		attachments: [online('Survey.pdf', 7), online('notes.txt', 9)],
		markers: [{ name: 'Duck', note: '', p: [0, 0, 0], photos: [online('a1.webp', 3)] }]
	} as unknown as CloudScanT;
	const same = sameOnline(detail, existing);
	expect([...same.keys()]).toEqual(['entrance', 'file:Survey.pdf:7', 'photo:a1.webp']);
	const kept = new Map([...same, ['raw', online('raw.laz', 40)]]);
	expect(uploadList(detail, manifest, kept, []).map((u) => u.key)).toEqual([
		'thumb',
		'view',
		'small',
		'file:notes.txt:8',
		'photo:b2.jpg'
	]);
});

test('the recordings sent: those chosen that are here and not online yet', () => {
	const other = { ...recording, id: '1765000001000000000' };
	const existing = { recordings: [{ id: recording.id }] } as unknown as CloudScanT;
	const chosen = [recording.id, other.id, 'gone'];
	expect(recordingsToSend(chosen, [other, recording], null)).toEqual([recording, other]);
	expect(recordingsToSend(chosen, [other, recording], existing)).toEqual([other]);
});

test('the list in words: the markers photos together, a recording about its size', () => {
	const size = 2e6;
	expect(
		uploadText([
			{ key: 'raw', name: 'raw.laz', size },
			{ key: 'cover', name: 'cover.webp', size },
			{ key: 'file:Survey.pdf:7', name: 'Survey.pdf', size },
			{ key: 'photo:a1.webp', name: 'a1.webp', size },
			{ key: 'photo:b2.jpg', name: 'b2.jpg', size },
			{ key: 'rec:1765000000000000000', name: 'trip1', size }
		])
	).toBe(
		'Every point 2.0 MB · Cover photo 2.0 MB · Survey.pdf 2.0 MB · Marker photos 4.0 MB · ' +
			'trip1 (about) 2.0 MB'
	);
	expect(uploadText([])).toBe('');
});

test('the bar: where each upload starts, as their sizes become known', () => {
	const sizes = new Sizes([
		{ key: 'thumb', name: 'thumb.png', size: 10 },
		{ key: recordingKey('1'), name: 'trip1', size: 50 },
		{ key: recordingKey('2'), name: 'trip2', size: 5 }
	]);
	sizes.set('thumb', 4);
	sizes.set(recordingKey('1'), 40);
	expect(sizes.total).toBe(49);
	expect(sizes.start('thumb')).toBe(0);
	expect(sizes.start(recordingKey('2'))).toBe(44);
	expect(sizes.has('raw')).toBe(false);
});
