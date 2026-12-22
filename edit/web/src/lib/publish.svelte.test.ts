import { beforeEach, expect, test } from 'bun:test';
import { online } from '../test-firebase.ts';
import { account } from './account.svelte.ts';
import { cloud } from './cloud.svelte.ts';
import { emptyInfo } from './info.ts';
import { updateOnline } from './info.svelte.ts';
import { publisher, type FormT } from './publish.svelte.ts';
import type { CloudScanT, ManifestT, RecordingT, ScanDetailT } from './types/types.ts';

const copy = (name: string, size: number) => ({
	name,
	size,
	contentType: 'application/octet-stream',
	md5: `${name}-${size}`
});
const manifest = {
	format: 2,
	spacing: 5,
	points: 100,
	smallPoints: 10,
	view: { total: 100, shown: 10, labels: ['one'] },
	mesh: null,
	files: {
		thumb: copy('thumb.png', 10),
		view: copy('view.bin.gz', 20),
		mesh: null,
		small: copy('small.laz', 30),
		raw: copy('raw.laz', 40)
	}
} as unknown as ManifestT;

const detail = {
	id: 'local1',
	kind: 'final',
	name: 'Porth yr Ogof',
	folder: 'final_1',
	key: 'k1',
	cave: 'Porth yr Ogof',
	notes: null,
	saved: '2026-12-05 14:03:12',
	levelled: true,
	report: null,
	labels: ['one'],
	markers_list: [{ name: 'Duck', p: [1, 2, 3], photos: ['a1.webp'] }],
	marker_photos: [{ name: 'a1.webp', size: 3 }],
	info: { ...emptyInfo(), photo: 'entrance.webp' },
	info_photo: { name: 'entrance.webp', size: 5, modified: 1 },
	info_cover: null,
	info_files: [{ name: 'Survey.pdf', size: 7, modified: 1 }]
} as unknown as ScanDetailT;

const form: FormT = { labels: ['one'], public: true, startView: null, recordings: [] };

const recording: RecordingT = {
	id: '1765000000000000000',
	name: 'trip1',
	folder: 'trip1',
	duration_s: 60,
	files: [{ name: 'a.mcap', size: 100 }]
};

// The local server: the scan's copies made already as `made` says, its files, and its recording
// compressed to 50 bytes, `compressed` times. `reading` is called as each file is asked for, and
// may wait.
const local = { made: manifest, reading: async (_file: string) => {}, compressed: 0 };

globalThis.fetch = (async (url: string, req?: RequestInit) => {
	const path = url.replace(/^\/api\//, '').replace(/\?.*/, '');
	const bytes = (n: number) => new Response(new Uint8Array(n));
	if (path === `recordings/${recording.id}`) {
		if (req?.method === 'POST') local.compressed++;
		return Response.json({
			state: 'done',
			manifest: { format: 2, files: [copy('metadata.yaml', 10), copy('a.mcap.zst', 40)] }
		});
	}
	if (path === 'library/local1/publish')
		return Response.json({ state: 'done', manifest: local.made });
	const name = decodeURIComponent(path.split('/').pop()!);
	await local.reading(name);
	const copied = Object.values(local.made.files).find((f) => f?.name === name);
	return bytes(
		copied?.size ??
			{ photo: 5, 'Survey.pdf': 7, 'a1.webp': 3, 'metadata.yaml': 10, 'a.mcap.zst': 40 }[name]!
	);
}) as typeof fetch;

beforeEach(async () => {
	online.reset();
	local.made = manifest;
	local.reading = async () => {};
	local.compressed = 0;
	account.owner = true;
	await cloud.refresh();
	await publisher.prepare('local1', 7.5); // another spacing: nothing left of the test before
	await publisher.prepare('local1', 5);
	online.log = [];
});

const doc = () => [...online.docs.values()][0] as unknown as CloudScanT;
const sent = () => online.log.filter((l) => !l.startsWith('doc ')).map((p) => p.split('/').pop());
const pathsIn = (d: CloudScanT) =>
	[
		...Object.values(d.files),
		...(d.attachments ?? []),
		...d.markers.flatMap((m) => m.photos ?? []),
		...(d.recordings ?? []).flatMap((r) => r.files)
	].flatMap((f) => (f ? [f.path] : []));

test('a new scan: its files go up, small first, then its document', async () => {
	await publisher.publish(detail, { ...form, recordings: [recording.id] }, false, [recording]);
	expect(publisher).toMatchObject({ stage: 'done', error: null, slug: 'porth-yr-ogof' });
	expect(sent()).toEqual([
		'thumb.png',
		'view.bin.gz',
		'small.laz',
		'raw.laz',
		'entrance.webp',
		'Survey.pdf',
		'a1.webp',
		'metadata.yaml',
		'a.mcap.zst'
	]);
	expect(online.log.at(-1)).toBe(`doc ${publisher.published}`);
	expect(publisher.sent).toBe(10 + 20 + 30 + 40 + 5 + 7 + 3 + 10 + 40);
	expect(publisher.total).toBe(publisher.sent);
	expect(doc()).toMatchObject({
		name: 'Porth yr Ogof',
		slug: 'porth-yr-ogof',
		public: true,
		points: 100,
		savedAt: '2026-12-05 14:03:12',
		source: { folder: 'final_1', kind: 'final', key: 'k1' },
		recordings: [{ id: recording.id, name: 'trip1', duration_s: 60 }]
	});
	expect(pathsIn(doc()).sort()).toEqual([...online.files.keys()].sort());
});

test('one that failed part way carries on: what was sent stays sent', async () => {
	online.uploading = async (path) => {
		if (path.endsWith('Survey.pdf')) throw new Error('No connection');
	};
	await publisher.publish(detail, form, false);
	expect(publisher).toMatchObject({ stage: 'failed', error: 'No connection' });
	expect(online.docs.size).toBe(0);
	online.uploading = async () => {};
	await publisher.publish(detail, form, false);
	expect(publisher.stage).toBe('done');
	expect(sent()).toHaveLength(7); // each once
	expect(pathsIn(doc()).sort()).toEqual([...online.files.keys()].sort());
});

test('published again: only what changed goes up, and what it replaced is deleted', async () => {
	await publisher.publish(detail, form, false);
	await cloud.refresh();
	const [id] = online.docs.keys();
	online.log = [];
	const files = { ...manifest.files, small: copy('small.laz', 31) };
	local.made = { ...manifest, files };
	await publisher.prepare('local1', 4);
	await publisher.publish({ ...detail, info_files: [] }, { ...form, public: false }, false);
	expect(sent()).toEqual(['small.laz']);
	expect([...online.docs.keys()]).toEqual([id]);
	expect(doc()).toMatchObject({ public: false, attachments: [], files: { small: { size: 31 } } });
	expect(pathsIn(doc()).sort()).toEqual([...online.files.keys()].sort());
});

test('a file deleted online since the list was read is sent again', async () => {
	await publisher.publish(detail, form, false);
	await cloud.refresh();
	const { raw } = doc().files;
	online.files.delete(raw!.path); // as another tab, or the website, does
	const [id, was] = [...online.docs][0];
	online.docs.set(id, { ...was, files: { ...doc().files, raw: null } });
	online.log = [];
	await publisher.publish(detail, form, false);
	expect(sent()).toEqual(['raw.laz']);
	expect(pathsIn(doc()).sort()).toEqual([...online.files.keys()].sort());
});

test('Cancel stops it even while a file is being read from this computer', async () => {
	local.reading = async (name) => {
		if (name === 'Survey.pdf') publisher.cancelUpload();
	};
	await publisher.publish(detail, form, false);
	expect(publisher.stage).toBe('failed');
	expect(publisher.error).toStartWith('Cancelled');
	expect(sent()).toEqual(['thumb.png', 'view.bin.gz', 'small.laz', 'raw.laz', 'entrance.webp']);
});

test('nothing else changes the online scan while it is being published', async () => {
	await publisher.publish(detail, form, false);
	const id = publisher.published!;
	const refused: string[] = [];
	const refuse = (err: Error) => void refused.push(err.message);
	local.made = {
		...manifest,
		files: { ...manifest.files, small: copy('small.laz', 31) }
	};
	await publisher.prepare('local1', 4);
	online.uploading = async () => {
		await cloud.update(id, { public: false }).catch(refuse);
		await cloud.remove(id).catch(refuse);
		await updateOnline(cloud.scans[0], 'local1', { ...detail, info_files: [] }).catch(refuse);
	};
	await publisher.publish(detail, form, false);
	expect(refused).toHaveLength(3);
	expect(refused[0]).toContain('being published');
	expect(publisher.stage).toBe('done');
	expect(pathsIn(doc()).sort()).toEqual([...online.files.keys()].sort());
	await cloud.update(id, { public: false }); // and once it's done, as before
	expect(doc().public).toBe(false);
});

test('a scan mapped again between two tries has its new copies sent', async () => {
	online.uploading = async (path) => {
		if (path.endsWith('raw.laz')) throw new Error('No connection');
	};
	await publisher.publish(detail, form, false);
	online.uploading = async () => {};
	online.log = [];
	local.made = { ...manifest, files: { ...manifest.files, view: copy('view.bin.gz', 21) } };
	await publisher.prepare('local1', 5);
	await publisher.publish(detail, form, false);
	expect(sent()).toEqual(['view.bin.gz', 'raw.laz', 'entrance.webp', 'Survey.pdf', 'a1.webp']);
	expect(doc().files.view.size).toBe(21);
});

test('files are left alone if their document was written but the answer lost', async () => {
	online.written = () => {
		throw new Error('No connection');
	};
	await publisher.publish(detail, form, false);
	expect(publisher.stage).toBe('failed');
	await publisher.prepare('local1', 4); // drops what was sent for a scan not published
	await Bun.sleep(0);
	expect(online.files.size).toBe(7);
	expect(pathsIn(doc()).sort()).toEqual([...online.files.keys()].sort());
});

test('what was sent for a scan that is not published after all is deleted', async () => {
	online.uploading = async (path) => {
		if (path.endsWith('raw.laz')) throw new Error('No connection');
	};
	await publisher.publish(detail, form, false);
	expect(online.files.size).toBe(3);
	await publisher.prepare('local1', 4);
	await Bun.sleep(0);
	expect(online.files.size).toBe(0);
});

test('something changed while it uploads can be published once it ends', async () => {
	online.uploading = async () => publisher.edited(); // a marker placed, say
	await publisher.publish(detail, form, false);
	expect(publisher).toMatchObject({ stage: 'ready', published: [...online.docs.keys()][0] });
});

test('a cancel that is slow to answer leaves the copies asked for since alone', async () => {
	const cancelling = publisher.cancelPrepare();
	const preparing = publisher.prepare('local1', 6);
	await cancelling;
	expect(publisher.stage).toBe('preparing');
	await preparing;
	expect(publisher.stage).toBe('ready');
});

test('a separate scan given up for the one online leaves none of its files behind', async () => {
	await publisher.publish(detail, form, false);
	const [first] = online.docs.keys();
	online.uploading = async (path) => {
		if (path.endsWith('raw.laz')) throw new Error('No connection');
	};
	await publisher.publish(detail, form, true);
	expect(publisher.stage).toBe('failed');
	online.uploading = async () => {};
	await publisher.publish(detail, form, false);
	await Bun.sleep(0);
	expect([...online.docs.keys()]).toEqual([first]);
	expect([...online.files.keys()].sort()).toEqual(pathsIn(doc()).sort());
});

test('a recording already sent is not compressed again by the next try', async () => {
	online.written = () => {
		online.docs.clear(); // refused
		throw new Error('No connection');
	};
	const withRecording = { ...form, recordings: [recording.id] };
	await publisher.publish(detail, withRecording, false, [recording]);
	expect(publisher.stage).toBe('failed');
	online.written = () => {};
	await publisher.publish(detail, withRecording, false, [recording]);
	expect(publisher.stage).toBe('done');
	expect(local.compressed).toBe(1);
	expect(doc().recordings).toHaveLength(1);
	expect(publisher.sent).toBe(publisher.total);
});

test('putting the Info online sends only what changed, and deletes what it replaced', async () => {
	await publisher.publish(detail, form, false);
	await cloud.refresh();
	await Bun.sleep(2); // upload folders are named by the time
	const [photo, survey] = [doc().files.entrance!.path, doc().attachments![0].path];
	online.log = [];
	const info_files = [{ name: 'Survey.pdf', size: 8, modified: 2 }];
	await updateOnline(cloud.scans[0], 'local1', { ...detail, cave: 'Ogof', info_files });
	expect(sent()).toEqual(['Survey.pdf']);
	expect(doc()).toMatchObject({ cave: 'Ogof', files: { entrance: { path: photo } } });
	await Bun.sleep(0); // the old file goes behind
	expect(online.files.has(survey)).toBe(false);
	expect(pathsIn(doc()).sort()).toEqual([...online.files.keys()].sort());
	expect(cloud.scans[0].cave).toBe('Ogof');
});

test('an Info is online before its link picture is made again', async () => {
	await publisher.publish(detail, form, false);
	const share = { name: 'share.jpg', path: 'scans/x/1/share.jpg' };
	Object.assign(doc().files, { share });
	await cloud.refresh();
	let letDraw = () => {};
	const waiting = new Promise<void>((resolve) => (letDraw = resolve));
	globalThis.document = {
		createElement: () => ({ getContext: () => ({ fillRect() {} }) }),
		fonts: { load: () => waiting }
	} as unknown as Document;
	try {
		await updateOnline(cloud.scans[0], 'local1', { ...detail, notes: 'Wet' });
		expect(doc()).toMatchObject({ notes: 'Wet', files: { share } }); // it shows no notes
		await updateOnline(cloud.scans[0], 'local1', { ...detail, cave: 'Ogof' });
		expect(doc()).toMatchObject({ cave: 'Ogof', files: { share: null } });
	} finally {
		letDraw();
		Reflect.deleteProperty(globalThis, 'document');
	}
});
