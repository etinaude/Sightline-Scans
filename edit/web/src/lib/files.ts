// Dropped files and folders, and small formatting helpers.

export const EXTENSIONS = ['.pcd', '.ply', '.xyz', '.xyzn', '.xyzrgb', '.pts']; // cloudio.py's
// "PCD, PLY, … or PTS", for messages.
export const CLOUD_TYPES = EXTENSIONS.map((e) => e.slice(1).toUpperCase())
	.join(', ')
	.replace(/, (\w+)$/, ' or $1');

export const extOf = (name: string) => (name.match(/\.[^./]+$/) || [''])[0].toLowerCase();
export const isCloud = (name: string) => EXTENSIONS.includes(extOf(name));

// A name without what some system can't save a file under: path and reserved characters, and dots
// and spaces at the ends (nor is it hidden then). It may be empty.
export const cleanName = (name: string) =>
	name
		.normalize('NFC')
		.replace(/[<>:"/\\|?*\u0000-\u001f\u007f]/g, '_')
		.replace(/^[. ]+|[. ]+$/g, '');

// And not one of Windows's devices.
export const unreserved = (name: string) =>
	/^(con|prn|aux|nul|com\d|lpt\d)(\.|$)/i.test(name) ? `_${name}` : name;

export const newId = () =>
	crypto.randomUUID ? crypto.randomUUID().slice(0, 13) : Math.random().toString(36).slice(2, 12);

// A cloud's path file (where the scanner went): map.pcd's is map.path.csv.
const PATH_SUFFIX = '.path.csv';
const isPath = (name: string) => name.toLowerCase().endsWith(PATH_SUFFIX);

export type FoundT = { file: File; label: string; inFolder?: boolean; path?: File };

// The files chosen in a file input, which is then cleared so that choosing the same file again
// still counts as a change. Taken first: clearing the input empties its list.
export function takeFiles(input: { files: FileList | null; value: string }): File[] {
	const files = [...(input.files ?? [])];
	input.value = '';
	return files;
}

// Files from a drop, including the contents of dropped folders (only point clouds, and for a pair
// like merged.pcd + merged.ply in one folder, only the PCD). A cloud's path file, dropped with it
// or in its folder, goes with it.
export async function filesFromDrop(dt: DataTransfer): Promise<FoundT[]> {
	// Entries must be taken before the first await: the drop data is gone after that.
	const entries = [...dt.items]
		.filter((i) => i.kind === 'file')
		.map((i) => (i.webkitGetAsEntry ? i.webkitGetAsEntry() : null));
	if (!entries.length || entries.some((e) => !e))
		return withPaths([...dt.files].map((file) => ({ file, label: file.name })));
	const found: FoundT[] = [];
	for (const entry of entries as FileSystemEntry[]) await walk(entry, found, false);
	const stems = new Set(
		found.filter((f) => extOf(f.label) === '.pcd').map((f) => f.label.slice(0, -4))
	);
	return withPaths(
		found.filter(
			(f) => !(f.inFolder && extOf(f.label) === '.ply' && stems.has(f.label.slice(0, -4)))
		)
	);
}

// Path files given to the cloud of the same name beside them, and left out of the list. One with
// no cloud is skipped in a folder (as other files there are), or else refused like any file that
// isn't a cloud.
export function withPaths(found: FoundT[]): FoundT[] {
	const stem = (label: string) => label.slice(0, label.length - extOf(label).length);
	const clouds = new Map(found.filter((f) => isCloud(f.label)).map((f) => [stem(f.label), f]));
	const out: FoundT[] = [];
	for (const f of found) {
		if (!isPath(f.label)) {
			out.push(f);
			continue;
		}
		const cloud = clouds.get(f.label.slice(0, f.label.length - PATH_SUFFIX.length));
		if (cloud) cloud.path = f.file;
		else if (!f.inFolder) out.push(f);
	}
	return out;
}

async function walk(entry: FileSystemEntry, found: FoundT[], inFolder: boolean) {
	if (entry.isFile) {
		if (inFolder && !isCloud(entry.name) && !isPath(entry.name)) return;
		const file = await new Promise<File>((res, rej) =>
			(entry as FileSystemFileEntry).file(res, rej)
		);
		found.push({ file, label: entry.fullPath.replace(/^\/+/, ''), inFolder });
	} else if (entry.isDirectory) {
		const reader = (entry as FileSystemDirectoryEntry).createReader();
		const children: FileSystemEntry[] = [];
		for (;;) {
			const batch = await new Promise<FileSystemEntry[]>((res, rej) =>
				reader.readEntries(res, rej)
			);
			if (!batch.length) break;
			children.push(...batch);
		}
		children.sort((a, b) => a.name.localeCompare(b.name));
		for (const child of children) await walk(child, found, true);
	}
}

export function fmtSize(n: number) {
	if (n >= 1e9) return `${(n / 1e9).toFixed(1)} GB`;
	if (n >= 1e6) return `${(n / 1e6).toFixed(1)} MB`;
	return `${Math.max(1, Math.round(n / 1e3))} kB`;
}

// "11 s", "33 min".
export const fmtDuration = (s: number) =>
	s < 120 ? `${Math.round(s)} s` : `${Math.round(s / 60)} min`;

// "13,131", "1.8 M".
export const countText = (n: number) =>
	n >= 1e6 ? `${(n / 1e6).toFixed(1)} M` : n.toLocaleString();

// "1.2 M points", "48,000 points".
export const pointsText = (n: number) => `${countText(n)} points`;

// "3 photos", or `one` for one ("a photo").
export const plural = (n: number, word: string, one = `1 ${word}`) =>
	n === 1 ? one : `${n} ${word}s`;

const two = (n: number) => String(n).padStart(2, '0');

// "2026-12-05 14:03", in this computer's time zone.
export const localTime = (d: Date) =>
	`${d.getFullYear()}-${two(d.getMonth() + 1)}-${two(d.getDate())} ` +
	`${two(d.getHours())}:${two(d.getMinutes())}`;

// An ISO-style time ("2026-12-05T14:03:12…") to the minute: "2026-12-05 14:03".
export const savedText = (iso: string) => iso.replace('T', ' ').slice(0, 16);

// When a published scan was saved (its savedAt is local time, as written), else when it was
// published.
export function savedDate(s: { savedAt: string | null; createdAt: Date | null }): Date | null {
	const saved = s.savedAt ? new Date(s.savedAt.replace(' ', 'T')) : null;
	return saved && !isNaN(saved.getTime()) ? saved : s.createdAt;
}

export function defaultName() {
	const d = new Date();
	return (
		`final_${d.getFullYear()}${two(d.getMonth() + 1)}${two(d.getDate())}_` +
		`${two(d.getHours())}${two(d.getMinutes())}${two(d.getSeconds())}`
	);
}

// The name a download is saved under: the scan's name, with the file's extension(s), if any.
export function disposition(name: string, file: string) {
	const dot = file.indexOf('.');
	return saveAs(dot < 0 ? name : `${name}${file.slice(dot)}`);
}

// A download saved under this name: ASCII for old browsers, exact for others. RFC 5987 allows no
// ' ( ) * unescaped, which encodeURIComponent leaves, and Firefox drops a filename* with them.
export function saveAs(full: string) {
	const ascii = full.replace(/[^A-Za-z0-9 ._()-]/g, '_');
	const exact = encodeURIComponent(full).replace(
		/['()*]/g,
		(c) => `%${c.charCodeAt(0).toString(16).toUpperCase()}`
	);
	return `attachment; filename="${ascii}"; filename*=UTF-8''${exact}`;
}

const PHOTO_SIZE = 1600; // pixels, the longer side of a photo at most

// A photo (of the entrance, the cover, or for a marker) at most `size` pixels across, as WebP
// (JPEG in a browser that can't make WebP). Drawing it again also leaves out its EXIF, such as
// where a phone took it.
export async function smallPhoto(file: File, size = PHOTO_SIZE): Promise<Blob> {
	let img: ImageBitmap;
	try {
		img = await createImageBitmap(file, { imageOrientation: 'from-image' });
	} catch {
		throw new Error(`${file.name} isn't a picture this browser can read.`);
	}
	const k = Math.min(1, size / Math.max(img.width, img.height));
	const canvas = document.createElement('canvas');
	canvas.width = Math.max(1, Math.round(img.width * k));
	canvas.height = Math.max(1, Math.round(img.height * k));
	const ctx = canvas.getContext('2d')!;
	ctx.imageSmoothingQuality = 'high';
	ctx.drawImage(img, 0, 0, canvas.width, canvas.height);
	img.close();
	const encode = (type: string, quality: number) =>
		new Promise<Blob | null>((resolve) => canvas.toBlob(resolve, type, quality));
	let blob = await encode('image/webp', 0.82);
	if (blob?.type !== 'image/webp') blob = await encode('image/jpeg', 0.85);
	if (!blob) throw new Error('Couldn’t make the photo smaller.');
	return blob;
}

// A scan's picture for the lists, as WebP (several times smaller than PNG, so a page of scans
// loads quickly), or PNG in a browser that can't make WebP. With its file name.
export function toThumb(canvas: HTMLCanvasElement): Promise<{ blob: Blob; name: string }> {
	return new Promise((resolve, reject) =>
		canvas.toBlob(
			(b) => {
				if (!b) return reject(new Error('Couldn’t make the picture.'));
				resolve({ blob: b, name: b.type === 'image/webp' ? 'thumb.webp' : 'thumb.png' });
			},
			'image/webp',
			0.82
		)
	);
}
