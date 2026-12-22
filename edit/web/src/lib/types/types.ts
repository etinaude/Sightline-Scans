// The app's shared types: what edit.sh's server sends (server.py's Job.status() and the files it
// serves), the online library's documents, and a few of the pages' own.
import type { CloudInfoT, InfoT } from '#lib/info.ts';
import type { CameraT } from '#lib/viewer/viewer.ts';

export type TaskT = 'merge' | 'find' | 'drop' | 'area' | 'cut' | 'walls' | 'save';
export type CleanupT = 'strays' | 'ghosts' | 'area' | 'cut'; // what a step took out of the map
export type JobStateT = 'idle' | 'running' | 'done' | 'failed' | 'cancelled';

export type FitT = {
	overlap: number;
	agreement: number;
	rms_m: number;
};

export type ReportFileT = {
	label: string;
	index: number;
	points_used: number;
	fit?: FitT | null;
};

export type ReportT = {
	files: ReportFileT[];
	points: number;
};

// The merge's 'done' event.
export type ResultT = {
	out_dir?: string | null;
	report?: ReportT | null;
	labels?: string[];
	warnings?: string[];
};

export type RemovedT = {
	points: number; // before
	kept: number;
	removed: number;
};

export type WallsInfoT = {
	triangles: number;
	spacing_m: number;
};

// The merged map, then each trim of it.
export type StageT = {
	kind: 'merge' | CleanupT;
	info: RemovedT | null;
	walls: WallsInfoT[];
};

export type SavedT = {
	dir: string;
	files: string[];
};

export type JobT = {
	id?: string;
	state: JobStateT;
	task?: TaskT | null;
	progress?: number;
	log?: string[];
	log_total?: number;
	error?: string | null;
	result?: ResultT | null;
	view?: boolean;
	saved?: SavedT | null;
	stages?: StageT[];
	files?: { id: string; label: string; size: number }[];
	out_root?: string;
	source?: { id: string; name: string; kind: ScanKindT } | null; // the library scan it edits
};

// view.json: the points in view.bin are float32 xyz relative to `centre`, then uint8
// intensity, then uint8 source (which input file each point came from), then (with `fit`)
// uint8 fit: 0-254 is 0-10 cm on a square-root scale, 255 not checked.
export type ViewHeaderT = {
	total: number;
	shown: number;
	centre: [number, number, number];
	min: [number, number, number];
	max: [number, number, number];
	labels: string[];
	intensity: boolean;
	spacing: number;
	fit?: FitSummaryT | null; // with 2 or more scans: view.bin has a fit byte per point too
	path?: PathHeaderT | null; // where the scanner went, if the scan's path was saved
};

// view.bin holds from `offset` the path's rows: float32 xyz (relative to `centre`), float32 time
// (s), uint32 how many of the points (in order) had been scanned by then (viewdata.py, track.py).
export type PathHeaderT = {
	count: number;
	breaks: number[]; // rows that start another part (the next scan of a merge): not joined
	start: number; // seconds, at the first row
	end: number; // and the last
	offset: number; // bytes into view.bin, a multiple of 4
};

// Where the merged scans disagree, per scan (centimetres), and the worst spot.
export type FitSummaryT = {
	scans: { median_cm: number | null; p95_cm: number | null; checked: number }[];
	worst: [number, number, number] | null; // map coordinates
	worst_cm: number | null;
};

// mesh.json: mesh.bin holds float32 vertex xyz (relative to `centre`), uint32 triangle
// corners, then uint8 intensity and source per vertex.
export type MeshHeaderT = {
	vertices: number;
	triangles: number;
	centre: [number, number, number];
};

export type FileStatusT = 'queued' | 'uploading' | 'ready' | 'error' | 'removed';

// A dropped file, in the list.
export type FileItemT = {
	id: string;
	label: string;
	size: number;
	file?: File;
	path?: File; // where the scanner went (its map.path.csv), sent after it
	status: FileStatusT;
	progress: number;
	msg: string;
};

export type AlertT = {
	title: string;
	text: string;
};

export type ColourModeT = 'height' | 'scan' | 'intensity' | 'fit';
export type ShowT = 'points' | 'walls' | 'both';

// The scans on this computer, as library.py describes them.
export type ScanKindT = 'final' | 'merge' | 'session' | 'cloud' | 'saving';
export type BuildStateT = 'none' | 'queued' | 'running' | 'done' | 'failed' | 'cancelled';

// A scan in the list: cheap facts, from report.json and the cloud's header.
export type ScanT = {
	id: string;
	kind: ScanKindT;
	folder: string; // relative to the library's folder
	name: string;
	cave: string | null; // the place it's of, and its name (#lib/info.ts)
	notes: string | null;
	saved: string | null; // local time as written, no time zone
	modified: number | null; // seconds since 1970
	points: number | null;
	size: number; // bytes
	scans: number | null; // source scans merged into it
	walls: boolean;
	levelled: boolean;
	markers: number;
	trims: number;
	fit: { overlap: number; rms_m: number } | null; // the merge's weakest fit
	problem: string | null;
	viewable: boolean;
	ready: boolean; // its view files and thumbnail are made
	key: string | null; // of those files: changes when the scan does
	extent: [number, number, number] | null; // metres, once ready
	building?: BuildStateT | null;
	tags: string[]; // the Info tab's (info.json)
	description: string; // likewise
};

export type BuildT = {
	state: BuildStateT;
	progress?: number;
	error?: string | null;
	log?: string | null;
};

// A marker as markers.json has it: its photos are files in the scan's photos/ folder.
export type SavedMarkerT = {
	name: string;
	note?: string;
	p: [number, number, number];
	photos?: string[];
};

// A scan's markers, each with those of its photos that are there (library.py marker_details).
export type MarkerDetailsT = {
	markers_list: SavedMarkerT[];
	marker_photos: { name: string; size: number }[]; // the markers' photos, each once
};

// A published scan's marker: its photos uploaded (to an upload folder's photos/).
export type CloudMarkerT = Omit<SavedMarkerT, 'photos'> & { photos?: CloudFileT[] };

// A final scan's report.json: its merge's report, and what was done to it after.
export type ScanReportT = ReportT & {
	merge?: ReportT | null;
	trims?: RemovedT[]; // strays
	edits?: (RemovedT & { kind: CleanupT })[]; // and the rest
	walls?: WallsInfoT | null;
};

export type ScanDetailT = ScanT & {
	saved_name: string; // the name it was saved as: its name when the Info tab gives none
	path: string;
	report: ScanReportT | null;
	labels: string[];
	files: { name: string; size: number }[];
	level: { up: [number, number, number]; from: 'points' | 'saved' } | null;
	build: BuildT | null;
} & MarkerDetailsT &
	InfoStateT;

// A file in a local scan's folder: its name, bytes, and when it was changed (ns).
export type LocalFileT = { name: string; size: number; modified: number };

// A local scan's Info (part of its details): info.json, its photo, the files added to it, and
// whether they can be written (not in a read-only folder, `info_problem`). A loose cloud file keeps
// its Info beside it.
export type InfoStateT = {
	info: InfoT | null;
	info_photo: LocalFileT | null;
	info_cover: LocalFileT | null; // the Publish page's
	info_files: LocalFileT[];
	info_writable: boolean;
	info_problem: string | null;
};

// What server.py's /info answers: the Info, and the scan's name, cave, notes and tags as it
// now makes them.
export type InfoAnswerT = InfoStateT & Pick<ScanT, 'name' | 'cave' | 'notes' | 'tags'>;

// What publish.py prepare writes, as the local server describes it (manifest.json).
export type PublishFileT = {
	name: string;
	size: number;
	contentType: string;
	points?: number;
	// The prepared file's MD5, base64 as Storage's md5Hash. The picture goes online as WebP but
	// keeps the PNG's MD5. Missing on scans published before MD5s were kept.
	md5?: string;
};

export type PublishPartT = 'raw' | 'small' | 'view' | 'mesh' | 'thumb';

// How many points the small copy keeps at one of the spacings offered.
export type SpacingOptionT = { spacing: number; points: number };

export type ManifestT = {
	format: number;
	spacing: number; // cm: the one asked for, or coarser if that kept more than smallMax points
	points: number;
	smallPoints: number;
	smallMax: number;
	options: SpacingOptionT[];
	view: ViewHeaderT;
	mesh: MeshHeaderT | null;
	files: Record<Exclude<PublishPartT, 'mesh'>, PublishFileT> & { mesh: PublishFileT | null };
};

export type PublishBuildT = BuildT & { manifest?: ManifestT };

// A raw recording on this computer (recordings.py): a session's ROS 2 bag as the rig recorded it,
// known by when it started (ns since 1970, as a string: past 2^53).
export type RecordingT = {
	id: string;
	name: string; // its session's folder
	folder: string; // that, relative to the scans folder
	duration_s: number | null;
	files: { name: string; size: number }[]; // its .mcap files
};

// All of them, and those a scan was made from as far as the server can tell.
export type RecordingsT = { recordings: RecordingT[]; linked: string[] };

// A recording compressed to publish (publish.py recording): metadata.yaml and each .mcap.zst.
export type RecordingBuildT = BuildT & { manifest?: { format: number; files: PublishFileT[] } };

// A raw recording published with a scan.
export type CloudRecordingT = {
	id: string;
	name: string;
	duration_s: number | null;
	files: CloudFileT[];
};

// One uploaded file: where it is in Storage, and the link anyone can fetch it from.
export type CloudFileT = PublishFileT & { path: string; url: string };

// A published scan: the Firestore document scans/{id} (the rules check its shape).
export type CloudScanT = {
	id: string;
	name: string;
	slug?: string | null; // its address, /scans/<slug> (#lib/slug.ts); missing on older scans
	cave: string | null;
	notes: string | null;
	labels: string[];
	public: boolean;
	savedAt: string | null;
	createdAt: Date | null;
	updatedAt: Date | null;
	points: number;
	smallPoints: number;
	spacing?: number; // the small copy's point spacing (cm, to the mm); missing on older scans
	percent?: number; // those scans' share of the points instead (1-10)
	levelled: boolean;
	walls: WallsInfoT | null;
	trims: number;
	markers: CloudMarkerT[];
	merge: ReportT | null;
	view: ViewHeaderT;
	mesh: MeshHeaderT | null;
	startView?: CameraT | null; // where the 3D view opens (Publish page); missing: the whole scan
	source: { folder: string; kind: ScanKindT; key: string | null } | null;
	info?: CloudInfoT | null; // the Info tab's; missing on scans published before it
	attachments?: CloudFileT[] | null; // the files added in the Info tab, to download
	recordings?: CloudRecordingT[] | null; // the raw recordings, if the owner published them
	// The owner can delete the full copy, the walls and the picture (ScanEdit); the viewer's points
	// and the small copy always stay.
	files: {
		small: CloudFileT;
		view: CloudFileT;
		raw: CloudFileT | null;
		mesh: CloudFileT | null;
		thumb: CloudFileT | null;
		entrance?: CloudFileT | null; // the Info tab's photo
		cover?: CloudFileT | null; // the Publish page's photo, on its card in place of thumb
		// A small copy of the card's picture (cover, else thumb) as a data: URL, so the list shows it
		// with the documents (cloud.svelte.ts cardFile); `path` is the file it was made from.
		card?: CloudFileT | null;
		share?: CloudFileT | null; // share.jpg, the picture link previews show (#lib/share.ts)
	};
	format: 1;
};
