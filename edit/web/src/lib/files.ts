// Files chosen or dropped, and the names files are saved under.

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
