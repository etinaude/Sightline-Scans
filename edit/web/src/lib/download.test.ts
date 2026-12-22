import { afterEach, describe, expect, test } from 'bun:test';
import {
	contents,
	infoOf,
	markersCsv,
	readme,
	safeName,
	scanJson,
	wallsHeader,
	wallsPly,
	zipPlan,
	zipSize,
	zipStream,
	type NamesT
} from './download.ts';
import type { CloudFileT, CloudScanT } from './types/types.ts';

const file = (name: string, size: number): CloudFileT => ({
	name,
	size,
	contentType: 'application/octet-stream',
	path: `scans/abc/1/${name}`,
	url: `https://files.test/${name}`
});

// A walled, levelled scan with markers and every file; the walls are two triangles.
// Any field can be overridden, malformed ones too: the zip must read them defensively.
function scan(over: Record<string, unknown> = {}): CloudScanT {
	return {
		id: 'abc',
		name: 'Cave 1',
		cave: 'Some cave',
		notes: 'Wet',
		labels: ['A', 'B'],
		public: true,
		savedAt: '2026-12-05T14:03:12',
		createdAt: new Date('2026-12-05T15:00:00Z'),
		updatedAt: new Date('2026-12-06T09:00:00Z'),
		points: 1234567,
		smallPoints: 150000,
		percent: 3,
		levelled: true,
		walls: { triangles: 2, spacing_m: 0.05 },
		trims: 1,
		markers: [
			{ name: 'Duck', note: '', p: [-23.9593, -5.4748, -1.1524] },
			{ name: 'Sump, "deep"', note: 'cold\nwet', p: [1, 2, 3] }
		],
		merge: {
			points: 10,
			files: [{ label: 'A', index: 0, points_used: 5, fit: null }]
		},
		view: {
			total: 1234567,
			shown: 150000,
			centre: [10, 20, 30],
			min: [-1, -2, -3],
			max: [1, 2, 3],
			labels: ['A', 'B'],
			intensity: true,
			spacing: 0.02
		},
		mesh: { vertices: 4, triangles: 2, centre: [10, 20, 30] },
		source: null,
		files: {
			small: file('small.laz', 7),
			view: file('view.bin.gz', 100),
			raw: file('raw.laz', 11),
			mesh: file('mesh.bin.gz', 50),
			thumb: file('thumb.webp', 5)
		},
		format: 1,
		...over
	} as CloudScanT;
}

// mesh.bin for the scan above: 4 vertices relative to the centre, 2 triangles, then colours.
function meshBin() {
	const pos = new Float32Array([0, 0, 0, 1, 0, 0, 0, 1, 0, 0, 0, 1]);
	const tri = new Uint32Array([0, 1, 2, 0, 2, 3]);
	const out = new Uint8Array(pos.byteLength + tri.byteLength + 8);
	out.set(new Uint8Array(pos.buffer), 0);
	out.set(new Uint8Array(tri.buffer), pos.byteLength);
	return out;
}

function crc32(data: Uint8Array) {
	let c = -1;
	for (const b of data) {
		c ^= b;
		for (let k = 0; k < 8; k++) c = c & 1 ? (c >>> 1) ^ 0xedb88320 : c >>> 1;
	}
	return (c ^ -1) >>> 0;
}

// A zip's files, read from its central directory, each checked against its CRC-32.
function unzip(zip: Uint8Array) {
	const dv = new DataView(zip.buffer, zip.byteOffset, zip.byteLength);
	let end = zip.length - 22;
	while (dv.getUint32(end, true) !== 0x06054b50) end--;
	const count = dv.getUint16(end + 10, true);
	let at = dv.getUint32(end + 16, true);
	const files = new Map<string, { data: Uint8Array; method: number; utf8: boolean }>();
	for (let i = 0; i < count; i++) {
		expect(dv.getUint32(at, true)).toBe(0x02014b50);
		const flags = dv.getUint16(at + 8, true);
		const method = dv.getUint16(at + 10, true);
		const crc = dv.getUint32(at + 16, true);
		const size = dv.getUint32(at + 20, true);
		const nameLen = dv.getUint16(at + 28, true);
		const extra = dv.getUint16(at + 30, true);
		const comment = dv.getUint16(at + 32, true);
		const local = dv.getUint32(at + 42, true);
		const name = new TextDecoder().decode(zip.subarray(at + 46, at + 46 + nameLen));
		const start = local + 30 + dv.getUint16(local + 26, true) + dv.getUint16(local + 28, true);
		const data = zip.subarray(start, start + size);
		expect(crc32(data)).toBe(crc);
		files.set(name, { data, method, utf8: (flags & 0x800) !== 0 });
		at += 46 + nameLen + extra + comment;
	}
	return files;
}

const realFetch = globalThis.fetch;
afterEach(() => {
	globalThis.fetch = realFetch;
});

// Storage, as fetch sees it: each file's bytes by its link.
function serve(bodies: Record<string, Uint8Array<ArrayBuffer>>) {
	const asked: string[] = [];
	globalThis.fetch = (async (url: string) => {
		asked.push(url);
		const name = url.split('/').pop()!;
		const body = bodies[name];
		return body
			? new Response(body, { headers: { 'Content-Length': String(body.length) } })
			: new Response('gone', { status: 404 });
	}) as typeof fetch;
	return asked;
}

const bytes = (s: string) => new TextEncoder().encode(s);
const collect = async (s: ReadableStream<Uint8Array>) =>
	new Uint8Array(await new Response(s).arrayBuffer());
const text = (d: Uint8Array) => new TextDecoder().decode(d);

describe('safeName', () => {
	test('keeps ordinary names, spaces and accents', () => {
		expect(safeName('Jama Črna 2')).toBe('Jama Črna 2');
	});

	test('replaces path and reserved characters, trims dots and spaces', () => {
		expect(safeName(' ../a/b\\c:d*e?"f"<g>|h. ')).toBe('_a_b_c_d_e__f__g__h');
		expect(safeName('a\tb\nc')).toBe('a b c');
	});

	test('never empty, never a reserved Windows name, at most 80 characters', () => {
		expect(safeName('...')).toBe('scan');
		expect(safeName('')).toBe('scan');
		expect(safeName('CON')).toBe('_CON');
		expect(safeName('com1.txt')).toBe('_com1.txt');
		expect([...safeName('é'.repeat(200))].length).toBe(80);
		expect(safeName(`${'a'.repeat(79)}.b`)).toBe('a'.repeat(79)); // no dot left at the end
	});
});

describe('infoOf', () => {
	test('none on older scans, or when empty', () => {
		expect(infoOf(scan())).toBeNull();
		expect(infoOf(scan({ info: null }))).toBeNull();
		expect(infoOf(scan({ info: { description: ' ', tags: [], entrance: null } }))).toBeNull();
	});

	test('keeps only the parts there, of the right kind', () => {
		const info = infoOf(
			scan({
				info: { description: 'A cave', tags: ['wet', 3, ''], entrance: { lat: 46.1, lon: 14.2 } }
			})
		);
		expect(info).toEqual({
			description: 'A cave',
			tags: ['wet'],
			entrance: { lat: 46.1, lon: 14.2, alt: null }
		});
		expect(infoOf(scan({ info: { entrance: { lat: '46', lon: 14 } } }))).toBeNull();
	});
});

describe('zipPlan', () => {
	test('everything a scan has, in one folder, small files first and every point last', () => {
		const p = zipPlan(scan(), 'https://site.test/scans/abc');
		expect(p.zip).toBe('Cave 1.zip');
		expect(p.entries.map((e) => e.name)).toEqual([
			'Cave 1/README.txt',
			'Cave 1/scan.json',
			'Cave 1/markers.json',
			'Cave 1/markers.csv',
			'Cave 1/picture.webp',
			'Cave 1/Cave 1 walls.ply',
			'Cave 1/Cave 1 (small).laz',
			'Cave 1/Cave 1.laz'
		]);
		expect(p.entries.find((e) => e.name.endsWith('Cave 1.laz'))?.size).toBe(11);
	});

	test('leaves out what a scan lacks; adds the Info and the entrance photo when there', () => {
		const bare = zipPlan(
			scan({
				markers: [],
				mesh: null,
				files: { ...scan().files, raw: null, mesh: null, thumb: null }
			}),
			null
		);
		expect(bare.entries.map((e) => e.name.split('/')[1])).toEqual([
			'README.txt',
			'scan.json',
			'Cave 1 (small).laz'
		]);
		const full = zipPlan(
			scan({
				info: { description: 'A cave', tags: [], entrance: null },
				files: { ...scan().files, entrance: file('entrance.jpg', 9) } as CloudScanT['files']
			}),
			null
		);
		const names = full.entries.map((e) => e.name.split('/')[1]);
		expect(names).toContain('info.json');
		expect(names).toContain('entrance.jpg');
	});

	test('the files added to its Info, in files/, before the walls and points', () => {
		const p = zipPlan(
			scan({
				attachments: [
					file('Survey.pdf', 3),
					file('../up/and out.txt', 4), // a folder in the name: made safe
					file('survey.PDF', 5), // the same name to some systems: once
					{ name: 'no link', size: 1 }, // not a file: left out
					'junk'
				]
			}),
			null
		);
		const names = p.entries.map((e) => e.name.split('/').slice(1).join('/'));
		expect(names.filter((n) => n.startsWith('files/'))).toEqual([
			'files/Survey.pdf',
			'files/_up_and out.txt'
		]);
		expect(names.indexOf('files/Survey.pdf')).toBeLessThan(names.indexOf('Cave 1 walls.ply'));
		expect(p.entries.find((e) => e.name.endsWith('files/Survey.pdf'))).toMatchObject({
			what: 'the files',
			size: 3,
			url: 'https://files.test/Survey.pdf'
		});
		expect(contents(p)).toContain('the files added to its Info');
		expect(zipPlan(scan({ attachments: 'junk' }), null).entries.length).toBe(
			zipPlan(scan(), null).entries.length
		);
	});

	test('old scans: a PLY small copy, and a full copy the owner replaced', () => {
		const p = zipPlan(
			scan({
				files: { ...scan().files, small: file('small.ply', 7), raw: file('raw.pcd', 11) }
			}),
			null
		);
		const names = p.entries.map((e) => e.name.split('/')[1]);
		expect(names).toContain('Cave 1 (small).ply');
		expect(names).toContain('Cave 1.pcd');
	});
});

test('the tooltip says what this zip holds', () => {
	expect(contents(zipPlan(scan(), null))).toBe(
		'A zip of every point and a small copy, the walls, the markers, the picture, the details, ' +
			'and a README on using them'
	);
	const bare = scan({ markers: [], mesh: null, files: { ...scan().files, raw: null, mesh: null } });
	expect(contents(zipPlan(bare, null))).toStartWith(
		'A zip of a small copy of the points, the picture'
	);
});

describe('scan.json', () => {
	const names = zipPlan(scan(), null).entries.map((e) => e.name);

	test('the details, the link, the bounds in map coordinates, the files', () => {
		const p = zipPlan(scan(), 'https://site.test/scans/abc');
		const j = JSON.parse(text(p.entries[1].data!));
		expect(j).toMatchObject({
			name: 'Cave 1',
			cave: 'Some cave',
			notes: 'Wet',
			link: 'https://site.test/scans/abc',
			labels: ['A', 'B'],
			points: 1234567,
			smallPoints: 150000,
			percent: 3,
			levelled: true,
			trims: 1,
			markers: 2,
			walls: { triangles: 2, spacing_m: 0.05 },
			savedAt: '2026-12-05T14:03:12',
			publishedAt: '2026-12-05T15:00:00.000Z',
			bounds: { min: [9, 18, 27], max: [11, 22, 33] }
		});
		expect(j.merge.files[0].label).toBe('A');
		expect(j.files.raw).toBe('Cave 1.laz');
		expect(j.files.info).toBeUndefined();
		expect(names.length).toBe(8);
	});

	test('a point spacing instead of a percentage, whichever the scan has', () => {
		const s = scan({ spacing: 0.04 });
		delete (s as Record<string, unknown>).percent;
		const j = scanJson(s, null, {} as NamesT);
		expect(j).toMatchObject({ spacing: 0.04 });
		expect('percent' in j).toBe(false);
	});
});

test('markers.csv: as a saved scan writes it, with quoting', () => {
	expect(markersCsv(scan())).toBe(
		'name,x,y,z,note\r\nDuck,-23.9593,-5.4748,-1.1524,\r\n"Sump, ""deep""",1,2,3,"cold\nwet"\r\n'
	);
});

describe("the markers' photos", () => {
	const a = file('a1.webp', 30);
	const b = file('b2.jpg', 40);
	const pictured = () =>
		scan({
			markers: [
				{ name: 'Duck', note: '', p: [1, 2, 3], photos: [a, b] },
				{ name: 'Pitch', note: '', p: [4, 5, 6] },
				{ name: 'Again', note: '', p: [7, 8, 9], photos: [a] }
			]
		});

	test('go in photos/, each once, named in markers.json and .csv as a saved scan has them', () => {
		const plan = zipPlan(pictured(), null);
		const photos = plan.entries.filter((e) => e.what === 'the photos');
		expect(photos.map((e) => [e.name, e.url, e.size])).toEqual([
			['Cave 1/photos/a1.webp', a.url, 30],
			['Cave 1/photos/b2.jpg', b.url, 40]
		]);
		const json = plan.entries.find((e) => e.name === 'Cave 1/markers.json')!;
		expect(
			JSON.parse(new TextDecoder().decode(json.data)).markers.map(
				(m: { photos?: string[] }) => m.photos
			)
		).toEqual([['a1.webp', 'b2.jpg'], undefined, ['a1.webp']]);
		expect(markersCsv(pictured())).toBe(
			'name,x,y,z,note,photos\r\nDuck,1,2,3,,photos/a1.webp;photos/b2.jpg\r\n' +
				'Pitch,4,5,6,,\r\nAgain,7,8,9,,photos/a1.webp\r\n'
		);
		const readmeText = new TextDecoder().decode(
			plan.entries.find((e) => e.name === 'Cave 1/README.txt')!.data
		);
		expect(readmeText).toContain('2 photos taken at the markers');
		expect(contents(plan)).toContain('the markers and their photos');
	});

	test('only those that really are files, each under a name with no folder in it', () => {
		const odd = scan({
			markers: [
				{
					name: 'Duck',
					note: '',
					p: [1, 2, 3],
					photos: [file('../../up.jpg', 5), { name: 'no link', size: 1 }, a]
				}
			]
		});
		const plan = zipPlan(odd, null);
		expect(plan.entries.filter((e) => e.what === 'the photos').map((e) => e.name)).toEqual([
			'Cave 1/photos/_.._up.jpg',
			'Cave 1/photos/a1.webp'
		]);
		expect(markersCsv(odd)).toContain('photos/_.._up.jpg;photos/a1.webp');
	});

	test('none: no photos/ and no photos column', () => {
		const plan = zipPlan(scan(), null);
		expect(plan.entries.some((e) => e.name.includes('/photos/'))).toBe(false);
		expect(contents(plan)).not.toContain('their photos');
	});
});

describe('README', () => {
	const names = (over: Partial<NamesT> = {}): NamesT => ({
		raw: 'Cave 1.laz',
		small: 'Cave 1 (small).laz',
		walls: 'Cave 1 walls.ply',
		markers: 'markers.json',
		markersCsv: 'markers.csv',
		info: null,
		entrance: null,
		picture: 'picture.webp',
		...over
	});
	const now = new Date(2026, 11, 6);

	test('says what each file is, the frame, the fields and how to open them', () => {
		const r = readme(scan(), names(), 'https://site.test/scans/abc', now);
		expect(r).toStartWith(
			'Cave 1\nSome cave · saved 2026-12-05 14:03\nhttps://site.test/scans/abc\n\nDownloaded 2026-12-06. Units are metres.'
		);
		expect(readme(scan({ cave: 'Cave 1' }), names(), '', now)).toStartWith(
			'Cave 1\nsaved 2026-12-05 14:03\n'
		);
		for (const s of [
			'Cave 1.laz           Every point: 1,234,567 points, LAZ.',
			'The small copy: 150,000 points',
			'markers.json, .csv',
			'picture.webp',
			'The points, walls and markers share one frame',
			'where the lidar started the first scan',
			'Levelled: z is straight up.',
			'intensity_f',
			'point_source_id',
			'0.1 mm (the small copy: 1 mm)',
			'pdal info "Cave 1.laz"',
			'laspy.read("Cave 1.laz")',
			'las2txt -i "Cave 1.laz" -parse xyzip',
			'CloudCompare'
		])
			expect(r).toContain(s);
		expect(r).not.toContain('info.json');
		expect(r).not.toContain('@'); // no email addresses
		for (const line of r.split('\n')) expect(line.length).toBeLessThanOrEqual(80);
	});

	test('not levelled, no full copy, no walls or markers: says so and drops their lines', () => {
		const r = readme(
			scan({ levelled: false }),
			names({ raw: null, walls: null, markers: null, markersCsv: null }),
			null,
			now
		);
		expect(r).toContain('Not levelled');
		expect(r).not.toContain('share one frame');
		expect(r).not.toContain('intensity_f');
		expect(r).toContain('Positions are stored to 1 mm.');
		expect(r).toContain('laspy.read("Cave 1 (small).laz")');
		expect(r).not.toContain('The walls');
		expect(r).not.toContain('.ply');
	});

	test('a small scan keeps every point in the small copy too, and says so', () => {
		const r = readme(scan({ smallPoints: 1234567 }), names(), null, now);
		expect(r).toContain('The small copy: the same points to 1 mm, LAZ.');
		expect(r).not.toContain('spread evenly');
	});

	test('an entrance published roughly says so, in the README and info.json', () => {
		const s = scan({
			info: {
				description: '',
				tags: [],
				entrance: { lat: 1, lon: 2, alt: null },
				entranceApprox: true
			}
		});
		expect(infoOf(s)?.entranceApprox).toBe(true);
		const r = readme(s, names({ info: 'info.json' }), null, now);
		expect(r).toContain('rounded to about 1 km');
		for (const line of r.split('\n')) expect(line.length).toBeLessThanOrEqual(80);
	});

	test('the files added to its Info, by name', () => {
		const s = scan({ attachments: [file('Survey.pdf', 3), file('Notes.txt', 4)] });
		const r = readme(s, names({ attachments: 'files/' }), null, now);
		expect(r).toContain('files/               2 files added to its Info, as they were:');
		expect(r).toContain('Survey.pdf');
		expect(r).toContain('Notes.txt');
		for (const line of r.split('\n')) expect(line.length).toBeLessThanOrEqual(80);
		const one = readme(
			scan({ attachments: [file('a.pdf', 1)] }),
			names({ attachments: 'files/' }),
			null,
			now
		);
		expect(one).toContain('A file added to its Info');
		expect(readme(s, names(), null, now)).not.toContain('files/');
	});

	test('the Info and the entrance', () => {
		const s = scan({ info: { description: 'A cave', entrance: { lat: 1, lon: 2, alt: 3 } } });
		const r = readme(s, names({ info: 'info.json', entrance: 'entrance.jpg' }), null, now);
		expect(r).toContain('info.json            About the place: description, location.');
		expect(r).toContain('WGS84');
		expect(r).toContain('entrance.jpg         A photo of the place, such as its entrance.');
		expect(r).toContain("info.json's entrance places the scan");
		expect(r).not.toContain('rounded to about 1 km');
		for (const line of r.split('\n')) expect(line.length).toBeLessThanOrEqual(80);
	});
});

test('the walls as binary PLY, in map coordinates', () => {
	const h = scan().mesh!;
	const ply = wallsPly(h, meshBin().buffer);
	const head = wallsHeader(h);
	expect(text(ply.subarray(0, head.length))).toBe(head);
	expect(head).toContain('element vertex 4\n');
	expect(head).toContain('element face 2\n');
	const dv = new DataView(ply.buffer, head.length);
	expect([0, 4, 8, 12].map((o) => dv.getFloat32(o, true))).toEqual([10, 20, 30, 11]);
	const faces = head.length + 4 * 12;
	expect(ply[faces]).toBe(3);
	expect(new DataView(ply.buffer, faces + 1).getUint32(8, true)).toBe(2);
	expect(ply.length).toBe(faces + 2 * 13);
	expect(() => wallsPly(h, new ArrayBuffer(10))).toThrow('incomplete');
});

describe('the zip', () => {
	const laz = new Uint8Array(11).map((_, i) => i * 23);
	const small = new Uint8Array(7).map((_, i) => 200 - i);
	const pic = bytes('RIFFxWEBP');

	test('unzips to every file, stored, byte for byte, at the size predicted', async () => {
		const p = zipPlan(scan({ files: { ...scan().files, thumb: file('thumb.webp', 9) } }), null);
		const asked = serve({
			'raw.laz': laz,
			'small.laz': small,
			'thumb.webp': pic,
			'mesh.bin.gz': Bun.gzipSync(meshBin())
		});
		const seen: number[] = [];
		const zip = await collect(zipStream(p, new AbortController().signal, (d) => seen.push(d)));
		expect(zip.length).toBe(zipSize(p));
		// Progress moves as the files come, never back, and ends at the zip's size.
		expect(seen[0]).toBe(0);
		expect(seen.at(-1)).toBe(zip.length);
		expect(seen.filter((d) => d > 0 && d < zip.length).length).toBeGreaterThan(3);
		expect(seen.every((d, i) => i === 0 || d >= seen[i - 1])).toBe(true);
		const files = unzip(zip);
		expect([...files.keys()]).toEqual(p.entries.map((e) => e.name));
		for (const f of files.values()) {
			expect(f.method).toBe(0);
			expect(f.utf8).toBe(true);
		}
		expect(files.get('Cave 1/Cave 1.laz')!.data).toEqual(laz);
		expect(files.get('Cave 1/Cave 1 (small).laz')!.data).toEqual(small);
		expect(files.get('Cave 1/picture.webp')!.data).toEqual(pic);
		expect(files.get('Cave 1/Cave 1 walls.ply')!.data).toEqual(
			wallsPly(scan().mesh!, meshBin().buffer)
		);
		expect(text(files.get('Cave 1/README.txt')!.data)).toStartWith('Cave 1\n');
		expect(JSON.parse(text(files.get('Cave 1/markers.json')!.data)).markers).toHaveLength(2);
		// Fetched one at a time, the picture first and every point last.
		expect(asked.map((u) => u.split('/').pop())).toEqual([
			'thumb.webp',
			'mesh.bin.gz',
			'small.laz',
			'raw.laz'
		]);
	});

	test('a file that has gone stops it with a message', async () => {
		const p = zipPlan(scan({ mesh: null, files: { ...scan().files, mesh: null } }), null);
		serve({ 'small.laz': small, 'thumb.webp': pic });
		let cause: unknown = null;
		const zip = zipStream(p, new AbortController().signal, undefined, (e) => (cause = e));
		await expect(collect(zip)).rejects.toThrow("Couldn't download every point (404).");
		expect((cause as Error).message).toBe("Couldn't download every point (404).");
	});

	test('cancelling stops it', async () => {
		const p = zipPlan(scan({ mesh: null, files: { ...scan().files, mesh: null } }), null);
		serve({ 'raw.laz': laz, 'small.laz': small, 'thumb.webp': pic });
		const stop = new AbortController();
		const zip = zipStream(p, stop.signal, (done) => done > 100 && stop.abort());
		await expect(collect(zip)).rejects.toThrow();
	});
});

describe('raw recordings', () => {
	const rec = (id: string, name: unknown, files: unknown[] = [file('bag_0.mcap.zst', 13)]) => ({
		id,
		name,
		duration_s: 1960,
		files: [file('metadata.yaml', 2), ...files]
	});
	// Started 2026-12-11 22:19:46 UTC.
	const recorded = () =>
		scan({
			recordings: [
				rec('1797027586467716554', 'somerset big scan'),
				rec('1797021265034580002', 'Somerset Big Scan'), // the same folder to some systems
				rec('1797023378252288216', 'a/b', [{ name: 'no link' }]), // not a file: left out
				'junk'
			]
		});

	test('go last, in raw/, a folder each named after its session', () => {
		const p = zipPlan(recorded(), null);
		const names = p.entries.map((e) => e.name.split('/').slice(1).join('/'));
		expect(names.slice(-5)).toEqual([
			'Cave 1.laz',
			'raw/somerset big scan/metadata.yaml',
			'raw/somerset big scan/bag_0.mcap.zst',
			'raw/Somerset Big Scan (2)/metadata.yaml',
			'raw/Somerset Big Scan (2)/bag_0.mcap.zst'
		]);
		expect(p.entries.at(-1)).toMatchObject({
			what: 'the raw recordings',
			size: 13,
			url: 'https://files.test/bag_0.mcap.zst'
		});
		expect(contents(p)).toEndWith(
			'the picture, the raw recordings, the details, and a README on using them'
		);
		expect(contents(zipPlan(scan(), null))).not.toContain('raw recordings');
	});

	test('scan.json says when each was recorded', () => {
		const p = zipPlan(recorded(), null);
		const j = JSON.parse(text(p.entries[1].data!));
		expect(j.files.recordings).toBe('raw/');
		expect(j.recordings).toEqual([
			{ folder: 'raw/somerset big scan/', started: '2026-12-11T22:19:46.467Z', duration_s: 1960 },
			{
				folder: 'raw/Somerset Big Scan (2)/',
				started: '2026-12-11T20:34:25.034Z',
				duration_s: 1960
			}
		]);
		expect(JSON.parse(text(zipPlan(scan(), null).entries[1].data!)).recordings).toBeUndefined();
	});

	test('the README says what they are and how to open them', () => {
		const r = readme(recorded(), { ...zipNames(), recordings: 'raw/' }, null);
		expect(r).toContain('raw/                 The raw recordings: what the scanner recorded');
		expect(r).toContain('RAW RECORDINGS');
		expect(r).toContain('zstd -d --rm raw/*/*.mcap.zst');
		expect(r).toContain('ros2 bag info "raw/somerset big scan"');
		expect(r).toContain('raw/somerset big scan/');
		expect(r).toContain('started 2026-12-11 22:19 UTC, 33 min');
		expect(
			readme(
				scan({ recordings: [{ ...rec('1797027586467716554', 'short'), duration_s: 10.7 }] }),
				{ ...zipNames(), recordings: 'raw/' },
				null
			)
		).toContain('started 2026-12-11 22:19 UTC, 11 s');
		for (const line of r.split('\n')) expect(line.length).toBeLessThanOrEqual(80);
		expect(readme(scan(), zipNames(), null)).not.toContain('RAW RECORDINGS');
	});
});

const zipNames = (): NamesT => ({
	raw: 'Cave 1.laz',
	small: 'Cave 1 (small).laz',
	walls: null,
	markers: null,
	markersCsv: null,
	info: null,
	entrance: null,
	picture: null
});
