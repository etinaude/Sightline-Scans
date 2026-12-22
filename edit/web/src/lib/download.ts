// A published scan as one zip, made in the browser from its files in Storage (the website has no
// server of its own): the points (LAZ), the walls (PLY), the markers (with their photos, in
// photos/), its details (JSON), the picture, its Info, entrance photo and the files added to its
// Info (in files/) and its raw recordings (in raw/) when it has them, and a short README saying
// what each file is and how to open it. client-zip streams it: each file is fetched only when the zip gets to it, and stored as it
// is (LAZ, WebP and JPEG are compressed already). Chrome and Edge write it straight into the file
// picked; other browsers build it in memory, then download that.
import { makeZip, predictLength } from 'client-zip';
import { extOf, fmtDuration } from '#lib/files.ts';
import { counted, gunzip } from '#lib/streams.ts';
import type { CloudFileT, CloudScanT, MeshHeaderT } from '#lib/types/types.ts';

// The scan's Info (description, tags, the entrance in WGS84 degrees and metres). Older scans have
// none, and every part is optional.
export type InfoT = {
	description?: string;
	tags?: string[];
	entrance?: { lat: number; lon: number; alt: number | null };
	entranceApprox?: boolean; // the entrance was rounded to about 1 km to publish it
};

// One file in the zip: made here (data), fetched as it is (url), or the walls, fetched in the
// viewer's format and turned into PLY (url and walls).
export type EntryT = {
	name: string; // its path in the zip
	size: number; // its bytes in the zip
	what: string; // for messages: "every point", "the walls"…
	data?: Uint8Array;
	url?: string;
	walls?: MeshHeaderT;
	fetches?: number; // bytes fetched for it, when not its size (the walls come gzipped)
};

export type ZipPlanT = { zip: string; entries: EntryT[] };

// What each file is called in the zip, when the scan has it.
export type NamesT = {
	raw: string | null;
	small: string | null;
	walls: string | null;
	markers: string | null;
	markersCsv: string | null;
	info: string | null;
	entrance: string | null;
	picture: string | null;
	attachments?: string | null; // the folder of files added to its Info
	photos?: string | null; // the folder of the markers' photos
	recordings?: string | null; // the folder of its raw recordings
};

// A raw recording in the zip: the folder it's in (raw/<folder>/), and its files.
type ZipRecordingT = {
	folder: string;
	start: Date | null;
	duration_s: number | null;
	files: CloudFileT[];
};

const encode = (s: string) => new TextEncoder().encode(s);
const isNum = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v);
const json = (v: unknown) => `${JSON.stringify(v, null, 2)}\n`;

// A name every system can save a file under: no path or reserved characters, no dots or spaces
// at the ends, at most 80 characters.
export function safeName(name: string): string {
	const s = [
		...name
			.normalize('NFC')
			.replace(/\s+/g, ' ')
			.replace(/[<>:"/\\|?*\u0000-\u001f\u007f]/g, '_')
			.replace(/^[. ]+|[. ]+$/g, '')
	]
		.slice(0, 80)
		.join('')
		.replace(/[. ]+$/, '');
	if (!s) return 'scan';
	return /^(con|prn|aux|nul|com\d|lpt\d)(\.|$)/i.test(s) ? `_${s}` : s;
}

// A file in the document, if it really is one.
function fileOf(v: unknown): CloudFileT | null {
	const f = v as Partial<CloudFileT> | null | undefined;
	return f && typeof f.url === 'string' && typeof f.name === 'string' && isNum(f.size)
		? (f as CloudFileT)
		: null;
}

// The scan's Info, keeping only the parts that are there and of the right kind.
export function infoOf(scan: CloudScanT): InfoT | null {
	const raw = (scan as { info?: unknown }).info;
	if (!raw || typeof raw !== 'object') return null;
	const r = raw as Record<string, unknown>;
	const out: InfoT = {};
	if (typeof r.description === 'string' && r.description.trim()) out.description = r.description;
	if (Array.isArray(r.tags)) {
		const tags = r.tags.filter((t): t is string => typeof t === 'string' && t.trim() !== '');
		if (tags.length) out.tags = tags;
	}
	const e = r.entrance as Record<string, unknown> | null | undefined;
	if (e && typeof e === 'object' && isNum(e.lat) && isNum(e.lon))
		out.entrance = { lat: e.lat, lon: e.lon, alt: isNum(e.alt) ? e.alt : null };
	if (out.entrance && r.entranceApprox === true) out.entranceApprox = true;
	return Object.keys(out).length ? out : null;
}

// The files in a list that really are files, each under a name with no folder in it, nor hidden.
function filesOf(list: unknown, fallback: string): CloudFileT[] {
	if (!Array.isArray(list)) return [];
	return list.flatMap((v) => {
		const f = fileOf(v);
		return f ? [{ ...f, name: f.name.replace(/[/\\]/g, '_').replace(/^\.+/, '') || fallback }] : [];
	});
}

// The files added to its Info, each once.
function attachmentsOf(scan: CloudScanT): CloudFileT[] {
	const seen = new Set<string>();
	return filesOf((scan as { attachments?: unknown }).attachments, 'file').filter(
		(f) => !seen.has(f.name.toLowerCase()) && Boolean(seen.add(f.name.toLowerCase()))
	);
}

// A marker's photos, named as they are in photos/.
const photosOf = (m: CloudScanT['markers'][number]) => filesOf(m.photos, 'photo');

// Its raw recordings that really are, each in a folder of its own named after its session, its
// files under names with no folder in them.
export function recordingsOf(scan: CloudScanT): ZipRecordingT[] {
	const list = (scan as { recordings?: unknown }).recordings;
	if (!Array.isArray(list)) return [];
	const seen = new Set<string>();
	return list.flatMap((v) => {
		const r = v as Record<string, unknown> | null;
		const files = filesOf(r?.files, 'file');
		const listed = Array.isArray(r?.files) ? r.files.length : 0;
		if (!r || typeof r.id !== 'string' || !files.length || files.length < listed) return [];
		const base = safeName(typeof r.name === 'string' ? r.name : r.id);
		let folder = base;
		for (let n = 2; seen.has(folder.toLowerCase()); n++) folder = `${base} (${n})`;
		seen.add(folder.toLowerCase());
		const ms = /^\d{7,20}$/.test(r.id) ? Number(r.id.slice(0, -6)) : NaN;
		return [
			{
				folder,
				start: Number.isFinite(ms) ? new Date(ms) : null,
				duration_s: isNum(r.duration_s) ? r.duration_s : null,
				files
			}
		];
	});
}

// The walls' file, as long as the document says what's in it.
function wallsOf(scan: CloudScanT): { file: CloudFileT; header: MeshHeaderT } | null {
	const file = fileOf(scan.files.mesh);
	const h = scan.mesh;
	return file && h && isNum(h.vertices) && isNum(h.triangles) && h.centre?.length === 3
		? { file, header: h }
		: null;
}

// The details a reader of the zip wants, as plain JSON.
export function scanJson(scan: CloudScanT, link: string | null, names: NamesT) {
	const doc = scan as unknown as Record<string, unknown>;
	// How the small copy was thinned: a percentage, or (newer scans) a point spacing.
	const small = Object.fromEntries(
		['percent', 'spacing'].filter((k) => isNum(doc[k])).map((k) => [k, doc[k]])
	);
	const v = scan.view;
	const mm = (x: number) => Math.round(x * 1000) / 1000;
	const corner = (d: number[]) => d.map((x, i) => mm(v.centre[i] + x));
	return {
		name: scan.name,
		cave: scan.cave,
		notes: scan.notes,
		link,
		labels: scan.labels,
		points: scan.points,
		smallPoints: scan.smallPoints,
		...small,
		levelled: scan.levelled,
		bounds: v?.centre && v.min && v.max ? { min: corner(v.min), max: corner(v.max) } : null,
		merge: scan.merge,
		trims: scan.trims,
		walls: scan.walls,
		markers: scan.markers.length,
		savedAt: scan.savedAt,
		publishedAt: scan.createdAt?.toISOString() ?? null,
		updatedAt: scan.updatedAt?.toISOString() ?? null,
		...(names.recordings
			? {
					recordings: recordingsOf(scan).map((r) => ({
						folder: `${names.recordings}${r.folder}/`,
						started: r.start?.toISOString() ?? null,
						duration_s: r.duration_s
					}))
				}
			: {}),
		files: Object.fromEntries(Object.entries(names).filter(([, n]) => n))
	};
}

// The markers' photos, each once, in the order the markers have them.
export const markerPhotos = (scan: CloudScanT): CloudFileT[] => [
	...new Map(scan.markers.flatMap(photosOf).map((f) => [f.name, f])).values()
];

// The markers as a saved scan has them (markers.json and markers.csv), in the points' frame, their
// photos named as they are in photos/.
export function markersJson(scan: CloudScanT) {
	return {
		levelled: scan.levelled,
		markers: scan.markers.map((m) => ({
			name: m.name,
			note: m.note ?? '',
			p: m.p,
			...(photosOf(m).length ? { photos: photosOf(m).map((f) => f.name) } : {})
		}))
	};
}

export function markersCsv(scan: CloudScanT): string {
	const cell = (v: string | number) => {
		const s = String(v);
		return /[",\r\n]/.test(s) ? `"${s.replaceAll('"', '""')}"` : s;
	};
	const photos = markerPhotos(scan).length > 0; // a photos column only then
	const rows = [
		['name', 'x', 'y', 'z', 'note', ...(photos ? ['photos'] : [])],
		...scan.markers.map((m) => [
			m.name,
			...m.p,
			m.note ?? '',
			...(photos
				? [
						photosOf(m)
							.map((f) => `photos/${f.name}`)
							.join(';')
					]
				: [])
		])
	];
	return rows.map((r) => r.map(cell).join(',') + '\r\n').join('');
}

// The walls as binary PLY: the viewer's float32 positions, relative to the centre, made absolute
// again (so they match the points), and the triangles.
export function wallsHeader(h: MeshHeaderT): string {
	return [
		'ply',
		'format binary_little_endian 1.0',
		'comment The walls, in metres, in the same frame as the points',
		`element vertex ${h.vertices}`,
		'property float x',
		'property float y',
		'property float z',
		`element face ${h.triangles}`,
		'property list uchar uint vertex_indices',
		'end_header',
		''
	].join('\n');
}

export const wallsSize = (h: MeshHeaderT) =>
	wallsHeader(h).length + h.vertices * 12 + h.triangles * 13;

// mesh.bin (gunzipped): float32 xyz per vertex, then uint32 corners per triangle, then colours.
export function wallsPly(h: MeshHeaderT, bin: ArrayBuffer): Uint8Array {
	const { vertices: v, triangles: t, centre } = h;
	if (bin.byteLength < v * 12 + t * 12) throw new Error("The walls' file is incomplete.");
	const head = encode(wallsHeader(h));
	const out = new Uint8Array(wallsSize(h));
	out.set(head);
	const dv = new DataView(out.buffer);
	const pos = new Float32Array(bin, 0, v * 3);
	let at = head.length;
	for (let i = 0; i < v * 3; i++, at += 4) dv.setFloat32(at, pos[i] + centre[i % 3], true);
	const tri = new Uint32Array(bin, v * 12, t * 3);
	for (let i = 0; i < t * 3; i += 3) {
		out[at++] = 3;
		for (let k = 0; k < 3; k++, at += 4) dv.setUint32(at, tri[i + k], true);
	}
	return out;
}

// The README: what each file is, the coordinates, and how to open the points.
export function readme(
	scan: CloudScanT,
	names: NamesT,
	link: string | null,
	now = new Date()
): string {
	const W = 21; // the file names' column
	const out: string[] = [];
	const row = (name: string, ...text: string[]) => {
		const pad = ' '.repeat(W + 2);
		if (name.length < W) out.push(`  ${name.padEnd(W)}${text[0]}`);
		else out.push(`  ${name}`, pad + text[0]);
		out.push(...text.slice(1).map((t) => pad + t));
	};
	const type = (name: string) => extOf(name).slice(1).toUpperCase();
	const day = (d: Date) =>
		`${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
	const info = names.info ? infoOf(scan) : null;

	out.push(scan.name);
	const saved = scan.savedAt ? `saved ${scan.savedAt.replace('T', ' ').slice(0, 16)}` : null;
	// The place, unless it's the name already (scans are named by their place).
	const sub = [scan.cave !== scan.name && scan.cave, saved].filter(Boolean).join(' · ');
	if (sub) out.push(sub);
	if (link) out.push(link);
	out.push('', `Downloaded ${day(now)}. Units are metres.`, '', 'FILES');
	if (names.raw)
		row(names.raw, `Every point: ${scan.points.toLocaleString('en')} points, ${type(names.raw)}.`);
	// (A scan of fewer than 150,000 points keeps them all in the small copy, to 1 mm.)
	if (names.small && scan.smallPoints < scan.points)
		row(
			names.small,
			`The small copy: ${scan.smallPoints.toLocaleString('en')} points spread evenly,`,
			`${type(names.small)}. Quick to open.`
		);
	else if (names.small)
		row(names.small, `The small copy: the same points to 1 mm, ${type(names.small)}.`);
	if (names.walls) row(names.walls, 'The walls: a mesh over the points (simplified), PLY.');
	if (names.markers) row('markers.json, .csv', 'The markers: named spots (name, x y z, note).');
	const photos = markerPhotos(scan);
	if (names.photos && photos.length)
		row(
			names.photos,
			`${photos.length === 1 ? 'A photo' : `${photos.length} photos`} taken at the markers, named`,
			'by each marker in markers.json and .csv.'
		);
	row(
		'scan.json',
		'The details: place, notes, point counts, how the merge',
		'fitted, trims, walls, levelling, dates, link.'
	);
	if (names.info)
		row(
			names.info,
			'About the place: ' +
				[info?.description && 'description', info?.tags && 'tags', info?.entrance && 'location']
					.filter(Boolean)
					.join(', ') +
				'.',
			...(info?.entrance
				? [
						'Location: WGS84 latitude and longitude (degrees), and',
						info.entranceApprox
							? 'altitude (metres), rounded to about 1 km by the owner.'
							: 'altitude (metres).'
					]
				: [])
		);
	if (names.entrance) row(names.entrance, 'A photo of the place, such as its entrance.');
	if (names.picture) row(names.picture, 'The picture from above.');
	const added = attachmentsOf(scan);
	if (names.attachments && added.length)
		row(
			names.attachments,
			`${added.length === 1 ? 'A file' : `${added.length} files`} added to its Info, as they were:`,
			...added.map((f) => f.name)
		);
	const recs = recordingsOf(scan);
	if (names.recordings && recs.length)
		row(
			names.recordings,
			`The raw recordings: what the scanner recorded, before any`,
			'mapping. See RAW RECORDINGS below.'
		);

	out.push('', 'COORDINATES');
	const parts = ['points', names.walls && 'walls', names.markers && 'markers'].filter(Boolean);
	if (parts.length > 1)
		out.push(
			`  The ${parts.slice(0, -1).join(', ')} and ${parts.at(-1)} share one frame, so they line up as`,
			'  they are.'
		);
	out.push(
		'  The origin (0, 0, 0) is where the lidar started the first scan. x and y',
		'  point wherever it faced then, not north.',
		scan.levelled
			? '  Levelled: z is straight up.'
			: "  Not levelled: z is the lidar's up when it started, so only roughly vertical."
	);
	if (info?.entrance) out.push("  info.json's entrance places the scan on the Earth.");

	const laz = [names.raw, names.small].filter((n): n is string => !!n && extOf(n) === '.laz');
	if (laz.length) {
		const rawLaz = names.raw && extOf(names.raw) === '.laz';
		out.push('', 'POINT FIELDS (LAZ)');
		out.push('  intensity        How strongly the point reflected the laser, rounded.');
		if (rawLaz)
			out.push('  intensity_f      The same, exact: an extra field (every-point copy only).');
		out.push(
			'  point_source_id  Which scan the point came from: 0 is the first name in',
			'                   scan.json\'s "labels", 1 the second, and so on.',
			rawLaz && laz.length > 1
				? '  Positions are stored to 0.1 mm (the small copy: 1 mm).'
				: `  Positions are stored to ${rawLaz ? '0.1' : '1'} mm.`
		);
		const f = `"${laz[0]}"`;
		out.push(
			'',
			'OPENING THEM',
			'  CloudCompare   Open the .laz; colour it by a field under Properties >',
			'                 Scalar fields.',
			`  PDAL           pdal info ${f}`,
			`                 pdal translate ${f} points.csv`,
			'  Python         pip install "laspy[lazrs]"',
			`                 import laspy; las = laspy.read(${f})`,
			`                 las.x, las.y, las.z, las.${rawLaz ? 'intensity_f' : 'intensity'}, las.point_source_id`,
			`  LAStools       lasinfo -i ${f}`,
			`                 las2txt -i ${f} -parse xyzip -o points.txt`
		);
		if (names.walls) out.push('  The walls      Blender, MeshLab and CloudCompare open the .ply.');
	} else {
		out.push('', 'OPENING THEM', '  CloudCompare, MeshLab and PDAL open PLY, PCD and LAS files.');
	}

	if (names.recordings && recs.length) {
		const when = (r: ZipRecordingT) =>
			[
				r.start && `started ${r.start.toISOString().slice(0, 16).replace('T', ' ')} UTC`,
				r.duration_s !== null && fmtDuration(r.duration_s)
			]
				.filter(Boolean)
				.join(', ');
		out.push(
			'',
			'RAW RECORDINGS',
			`  Each folder in ${names.recordings} is one session as the scanner recorded it: a ROS 2 bag`,
			"  (MCAP) of the lidar's points and IMU readings, unprocessed. metadata.yaml",
			'  lists its topics and message types. Its .mcap files are compressed with',
			'  zstd; to use them, uncompress them in place, then open the folder:',
			`                 zstd -d --rm ${names.recordings}*/*.mcap.zst`,
			`                 ros2 bag info "${names.recordings}${recs[0].folder}"`
		);
		for (const r of recs) row(`${names.recordings}${r.folder}/`, when(r) || 'A recording.');
	}
	return out.join('\n') + '\n';
}

// Everything the zip will hold, in the order it's written: the small files first, every point
// last. All in one folder named after the scan, so unzipping never spills files about.
export function zipPlan(scan: CloudScanT, link: string | null, now = new Date()): ZipPlanT {
	const base = safeName(scan.name);
	const raw = fileOf(scan.files.raw);
	const small = fileOf(scan.files.small);
	const thumb = fileOf(scan.files.thumb);
	const entrance = fileOf((scan.files as Record<string, unknown>).entrance);
	const walls = wallsOf(scan);
	const info = infoOf(scan);
	const added = attachmentsOf(scan);
	const marked = scan.markers.length > 0;
	const photos = markerPhotos(scan);
	const recs = recordingsOf(scan);
	const names: NamesT = {
		raw: raw && `${base}${extOf(raw.name)}`,
		small: small && `${base} (small)${extOf(small.name)}`,
		walls: walls && `${base} walls.ply`,
		markers: marked ? 'markers.json' : null,
		markersCsv: marked ? 'markers.csv' : null,
		info: info && 'info.json',
		entrance: entrance && `entrance${extOf(entrance.name)}`,
		picture: thumb && `picture${extOf(thumb.name)}`,
		attachments: added.length ? 'files/' : null,
		photos: photos.length ? 'photos/' : null,
		recordings: recs.length ? 'raw/' : null
	};

	const entries: EntryT[] = [];
	const add = (name: string | null, what: string, part: Partial<EntryT> & { size: number }) => {
		if (name) entries.push({ name: `${base}/${name}`, what, ...part });
	};
	const text = (name: string | null, what: string, s: string) => {
		const data = encode(s);
		add(name, what, { data, size: data.length });
	};
	const fetched = (name: string | null, what: string, f: CloudFileT | null) => {
		if (f) add(name, what, { url: f.url, size: f.size });
	};
	text('README.txt', 'the README', readme(scan, names, link, now));
	text('scan.json', 'the details', json(scanJson(scan, link, names)));
	text(names.markers, 'the markers', json(markersJson(scan)));
	text(names.markersCsv, 'the markers', markersCsv(scan));
	text(names.info, 'the Info', json(info));
	fetched(names.picture, 'the picture', thumb);
	fetched(names.entrance, 'the photo of the place', entrance);
	for (const f of added) fetched(`files/${f.name}`, 'the files', f);
	for (const f of photos) fetched(`photos/${f.name}`, 'the photos', f);
	if (walls)
		add(names.walls, 'the walls', {
			url: walls.file.url,
			walls: walls.header,
			size: wallsSize(walls.header),
			fetches: walls.file.size
		});
	fetched(names.small, 'the small copy', small);
	fetched(names.raw, 'every point', raw);
	for (const r of recs)
		for (const f of r.files) fetched(`raw/${r.folder}/${f.name}`, 'the raw recordings', f);
	return { zip: `${base}.zip`, entries };
}

// What a zip holds, in a line: for the button's tooltip.
export function contents(plan: ZipPlanT): string {
	const has = (what: string) => plan.entries.some((e) => e.what === what);
	const parts = [
		has('every point') ? 'every point and a small copy' : 'a small copy of the points',
		has('the walls') && 'the walls',
		has('the markers') && (has('the photos') ? 'the markers and their photos' : 'the markers'),
		has('the Info') && 'the Info',
		has('the photo of the place') && 'the photo of the place',
		has('the files') && 'the files added to its Info',
		has('the picture') && 'the picture',
		has('the raw recordings') && 'the raw recordings'
	].filter(Boolean);
	return `A zip of ${parts.join(', ')}, the details, and a README on using them`;
}

// The zip's exact size in bytes.
export const zipSize = (plan: ZipPlanT) =>
	Number(predictLength(plan.entries.map((e) => ({ name: e.name, size: e.size }))));

async function get(e: EntryT, signal: AbortSignal): Promise<Response> {
	let res: Response;
	try {
		res = await fetch(e.url!, { signal });
	} catch (err) {
		if (signal.aborted) throw err;
		throw new Error(`Can't download ${e.what}: are you online?`);
	}
	if (!res.ok || !res.body) throw new Error(`Couldn't download ${e.what} (${res.status}).`);
	return res;
}

// The zip's files, each fetched when the zip asks for it, telling `got` its bytes as they come
// (the walls' gzipped bytes in proportion to the PLY they make, so the bar moves meanwhile).
async function* inputs(plan: ZipPlanT, signal: AbortSignal, got: (bytes: number) => void) {
	const lastModified = new Date();
	for (const e of plan.entries) {
		signal.throwIfAborted();
		const meta = { name: e.name, size: e.size, lastModified };
		if (e.data) {
			got(e.size);
			yield { ...meta, input: e.data };
		} else if (e.walls) {
			const scale = e.size / (e.fetches || e.size);
			const body = gunzip(counted((await get(e, signal)).body!, (n) => got(n * scale), signal));
			yield { ...meta, input: wallsPly(e.walls, await new Response(body).arrayBuffer()) };
		} else {
			yield { ...meta, input: counted((await get(e, signal)).body!, got, signal) };
		}
	}
}

// The zip as a stream, saying how far it has got: the files' bytes fetched so far (0 at once,
// and all of it at the end). `failed` hears why it stopped, if it does: Firefox's Response.blob()
// only says "aborted", whatever went wrong.
export function zipStream(
	plan: ZipPlanT,
	signal: AbortSignal,
	progress: (done: number, total: number) => void = () => {},
	failed: (err: unknown) => void = () => {}
): ReadableStream<Uint8Array> {
	const total = zipSize(plan);
	let done = 0;
	progress(0, total);
	const got = (bytes: number) => progress(Math.min(total, Math.round((done += bytes))), total);
	const zip = makeZip(inputs(plan, signal, got)).getReader();
	return new ReadableStream<Uint8Array>({
		async pull(out) {
			try {
				signal.throwIfAborted();
				const next = await zip.read();
				if (!next.done) return out.enqueue(next.value);
				progress(total, total);
				out.close();
			} catch (err) {
				failed(err);
				// Rather than throwing: Firefox reports a throw here as an uncaught error as well.
				out.error(err);
			}
		},
		cancel: (reason) => zip.cancel(reason)
	});
}

type PickerT = (options: {
	suggestedName: string;
	types: { description: string; accept: Record<string, string[]> }[];
}) => Promise<FileSystemFileHandle>;

const BIG = 1e9; // bytes: a zip this size may not fit in a browser's memory

// Make the zip and save it. Chrome and Edge ask where to save it first (that needs the click that
// started this, so nothing may be awaited before), then write it there as it comes. Other
// browsers build it in memory and download that. The file's name, or null if the Save dialog
// was closed. Throws on failure, or with the signal's reason when cancelled.
export async function saveZip(
	plan: ZipPlanT,
	signal: AbortSignal,
	progress: (done: number, total: number) => void
): Promise<string | null> {
	const pick = (globalThis as { showSaveFilePicker?: PickerT }).showSaveFilePicker;
	let handle: FileSystemFileHandle | null = null;
	if (pick) {
		try {
			handle = await pick({
				suggestedName: plan.zip,
				types: [{ description: 'Zip archive', accept: { 'application/zip': ['.zip'] } }]
			});
		} catch (err) {
			if ((err as Error).name === 'AbortError') return null;
			handle = null; // not allowed here (in a frame, say): in memory instead
		}
	}
	let cause: unknown = null;
	const zip = zipStream(plan, signal, progress, (err) => (cause ??= err));
	if (handle) {
		try {
			await zip.pipeTo(await handle.createWritable(), { signal });
		} catch (err) {
			// Some browsers make the file when it's picked: don't leave half of it.
			await (handle as { remove?: () => Promise<void> }).remove?.().catch(() => {});
			throw err;
		}
		return handle.name;
	}
	let blob: Blob;
	// Cancel settles it at once; the fetches and the zip wind down behind.
	const cancelled = new Promise<never>((_, reject) =>
		signal.addEventListener('abort', () => reject(signal.reason), { once: true })
	);
	try {
		blob = await Promise.race([
			new Response(zip, { headers: { 'Content-Type': 'application/zip' } }).blob(),
			cancelled
		]);
	} catch (err) {
		if (signal.aborted) throw err;
		if (cause) throw cause;
		if (zipSize(plan) < BIG) throw err;
		throw new Error(
			`${(err as Error).message} It may be too big for this browser's memory: Chrome and Edge ` +
				'save it straight to disk.'
		);
	}
	signal.throwIfAborted();
	const url = URL.createObjectURL(blob);
	const a = Object.assign(document.createElement('a'), { href: url, download: plan.zip });
	document.body.append(a);
	a.click();
	a.remove();
	setTimeout(() => URL.revokeObjectURL(url), 60_000); // once the browser has started saving it
	return plan.zip;
}
