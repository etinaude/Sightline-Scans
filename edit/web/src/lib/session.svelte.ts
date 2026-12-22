// The dropped files, the merge of them on the server, and the finishing steps since (cleaning up,
// walls, save). The server runs one task at a time per job; this polls it and loads what it makes.
// A scan from the library is finished the same way (edit): its job starts from the scan as it is.
import { replaceState } from '$app/navigation';
import { api, apiBuffer, apiJson, message, putFile, sleep } from '#lib/api.ts';
import { CLOUD_TYPES, extOf, isCloud, newId, type FoundT } from '#lib/files.ts';
import { defaultName } from '#lib/format.ts';
import { readHash, writeHash } from '#lib/hash.ts';
import { tools } from '#lib/tools.svelte.ts';
import type {
	AlertT,
	FileItemT,
	JobT,
	MeshHeaderT,
	StageT,
	ScanDetailT,
	TaskT,
	ViewHeaderT
} from '#lib/types/types.ts';
import { view } from '#lib/view.svelte.ts';

const FAILED: Partial<Record<TaskT, string>> = {
	find: "Couldn't look for those",
	drop: "Couldn't delete those",
	area: "Couldn't delete that",
	cut: "Couldn't cut that off",
	walls: "Couldn't make the walls",
	save: "Couldn't save"
};
// A name to save a scan as: server.py's NAME.
const NAME = /^[A-Za-z0-9][A-Za-z0-9_.-]{0,79}$/;

export const isMerge = (s: JobT) => !s.task || s.task === 'merge';
const currentStage = (s: JobT): StageT | null => s.stages?.at(-1) ?? null;

// The merge's settings when left empty: main.py's defaults (--min-overlap %, --voxel, --resolution
// m).
const MERGE_DEFAULTS = { minOverlap: 5, voxel: 0, resolution: 0.02 };

// A number setting, or the fallback when it's empty or out of range.
const setting = (v: number | null | undefined, fallback: number) =>
	typeof v === 'number' && Number.isFinite(v) && v >= 0 ? v : fallback;

const MERGE = ''; // the merge page's job, among scans' ids

// A job left for another, to come back to: what the server doesn't know of it.
type AsideT = Pick<
	Session,
	'files' | 'finalName' | 'carriedWalls' | 'savedAs' | 'cave' | 'notes'
> & {
	id: string;
	unsaved: boolean; // or being made
};

class Session {
	jobId = $state<string | null>(null);
	job = $state.raw<JobT>({ state: 'idle' });
	files = $state<FileItemT[]>([]);
	settings = $state({
		minOverlap: MERGE_DEFAULTS.minOverlap as number | null,
		voxel: null as number | null,
		resolution: MERGE_DEFAULTS.resolution as number | null
	});
	wallsDetail = $state('normal');
	finalName = $state('');
	// The cave and notes of the library scan being edited, carried into the new scan's report
	// (its Info tab, copied over by the server, has the rest).
	cave = '';
	notes = '';

	log = $state(''); // the merge's
	mergeBar = $state(0);
	finishMsg = $state(''); // the latest line of a finishing step's log
	finishBar = $state(0);
	progressShown = $state(false);
	resultShown = $state(false);
	error = $state.raw<AlertT | null>(null);
	finishError = $state.raw<AlertT | null>(null);
	carriedWalls = $state(0); // walls a library scan came with: not a step of this edit to undo
	savedAs = $state<string | null>(null); // the steps as last saved, if that was in this tab
	// A page shows this job's map, so what its steps make is loaded into the view. Off (on the
	// Publish page, say), a step that ends leaves the view alone; coming back loads it.
	onScreen = false;

	#uploading = false;
	#polls = 0; // runs of #poll begun,
	#polling = 0; // and the one following the job in hand; 0 when none is
	// A step (or Undo) has ended and what it made is loading: no other may start till then, or it
	// would never be polled (#poll is still busy) and the loading map would clear what it marks.
	#settling = $state(0);
	#loading: Promise<void> = Promise.resolve(); // into the view
	#logCount = 0;
	#of = MERGE; // what the job in hand is of: the library scan it edits, by its id, or MERGE
	#aside = new Map<string, AsideT>(); // jobs left for another, by what they're of
	#uploads = new Map<string, () => void>(); // file id -> abort

	get busy() {
		return this.job.state === 'running' || this.#settling > 0;
	}

	// The library scan this job edits, or null for a merge of dropped files.
	get source() {
		return this.job.source ?? null;
	}

	get stage() {
		return currentStage(this.job);
	}

	// Steps of this job's own since it began (clean-ups, walls), saved or not.
	get changed() {
		const stages = this.job.stages ?? [];
		return stages.length > 1 || (stages.at(-1)?.walls.length ?? 0) !== this.carriedWalls;
	}

	// The steps as they stand, to tell whether they've changed.
	get #steps() {
		const stages = this.job.stages ?? [];
		return `${stages.length}:${stages.at(-1)?.walls.length ?? 0}`;
	}

	// Has steps the last save hasn't.
	get unsaved() {
		return this.changed && !(this.job.saved && (this.savedAs ?? this.#steps) === this.#steps);
	}

	// What Undo would take back: not the walls a scan from the library came with.
	get undoable(): 'walls' | 'deleting' | null {
		const stages = this.job.stages ?? [];
		const walls = this.stage?.walls.length ?? 0;
		if (walls > (stages.length === 1 ? this.carriedWalls : 0)) return 'walls';
		return stages.length > 1 ? 'deleting' : null;
	}

	get pending() {
		return this.files.some((f) => f.status === 'queued' || f.status === 'uploading');
	}

	get ready() {
		return this.files.filter((f) => f.status === 'ready').length;
	}

	get runLabel() {
		if (this.pending) return 'Uploading…';
		if (this.busy) return 'Working…';
		return this.ready === 0 ? 'Merge' : this.ready === 1 ? 'View' : `Merge ${this.ready} files`;
	}

	setError(title: string, text?: string | null) {
		this.error = { title, text: text || '' };
	}

	setFinishError(title: string, text?: string | null) {
		this.finishError = { title, text: text || '' };
	}

	// In the finishing steps' alert, else the merge's.
	#fail(finishing: boolean, title: string, text?: string | null) {
		if (finishing) this.setFinishError(title, text);
		else this.setError(title, text);
	}

	// Numbered before its extension, which is how the server knows a file's type.
	#uniqueLabel(label: string) {
		const at = label.length - extOf(label).length;
		let out = label;
		for (let n = 2; this.files.some((f) => f.label === out); n++)
			out = `${label.slice(0, at)} (${n})${label.slice(at)}`;
		return out;
	}

	addFiles(found: FoundT[]) {
		if (!found.length) return;
		for (const { file, label, path } of found) {
			const f: FileItemT = {
				id: newId(),
				label: this.#uniqueLabel(label),
				size: file.size,
				file,
				path,
				status: 'queued',
				progress: 0,
				msg: ''
			};
			if (!isCloud(file.name)) {
				f.status = 'error';
				f.msg = `Can't read ${extOf(file.name) || 'this'} files; use ${CLOUD_TYPES}`;
			} else if (file.size === 0) {
				f.status = 'error';
				f.msg = 'The file is empty';
			}
			this.files.push(f);
		}
		this.#pumpUploads();
	}

	async #ensureJob() {
		if (this.jobId) return;
		this.#useJob((await apiJson<{ id: string }>('jobs', { method: 'POST' })).id);
	}

	// This page's job: in the URL, and the map its levelling and measurements belong to.
	#useJob(id: string) {
		this.jobId = id;
		writeHash({ job: id });
		view.setScope(`job:${id}`);
		tools.setScope(`job:${id}`, true);
	}

	async #pumpUploads() {
		if (this.#uploading) return;
		this.#uploading = true;
		try {
			await this.#ensureJob();
			let f: FileItemT | undefined;
			while ((f = this.files.find((x) => x.status === 'queued'))) {
				f.status = 'uploading';
				try {
					await this.#upload(f);
					if (f.status === 'uploading') f.status = 'ready';
				} catch (err) {
					if (f.status === 'uploading') {
						f.status = 'error';
						f.msg = message(err);
					}
				}
			}
		} catch (err) {
			this.setError('Upload failed', message(err));
		} finally {
			this.#uploading = false;
		}
	}

	// The cloud, then its path file (the server puts that beside it).
	async #upload(f: FileItemT) {
		const parts: [string, File][] = [[`jobs/${this.jobId}/files/${f.id}`, f.file!]];
		if (f.path) parts.push([`jobs/${this.jobId}/files/${f.id}/path`, f.path]);
		for (const [i, [url, file]] of parts.entries()) {
			const { done, abort } = putFile(url, file, f.label, (p) => {
				if (i === 0) f.progress = p;
			});
			this.#uploads.set(f.id, abort);
			try {
				await done;
			} finally {
				this.#uploads.delete(f.id);
			}
			if (f.status !== 'uploading') return; // removed meanwhile
		}
	}

	async removeFile(f: FileItemT) {
		if (this.busy) return;
		const i = this.files.indexOf(f);
		if (i < 0) return;
		this.files.splice(i, 1);
		const was = f.status;
		f.status = 'removed';
		if (was === 'uploading') this.#uploads.get(f.id)?.();
		if ((was === 'ready' || was === 'uploading') && this.jobId) {
			await api(`jobs/${this.jobId}/files/${f.id}`, { method: 'DELETE' }).catch(() => {});
		}
	}

	// Move file `id` to before `beforeId` (null: to the end).
	moveFile(id: string, beforeId: string | null) {
		const from = this.files.findIndex((f) => f.id === id);
		if (from < 0 || id === beforeId) return;
		const [f] = this.files.splice(from, 1);
		const to = beforeId === null ? -1 : this.files.findIndex((x) => x.id === beforeId);
		this.files.splice(to < 0 ? this.files.length : to, 0, f);
	}

	async clear() {
		this.error = null;
		this.resultShown = false;
		this.progressShown = false;
		this.job = { state: 'idle' }; // hides the finishing steps until the next merge
		for (const f of [...this.files]) await this.removeFile(f);
	}

	async runMerge() {
		const ready = this.files.filter((f) => f.status === 'ready');
		if (!ready.length || !this.jobId) return;
		this.error = null;
		this.resultShown = false;
		const s = this.settings;
		try {
			await api(`jobs/${this.jobId}/run`, {
				method: 'POST',
				json: {
					order: ready.map((f) => f.id),
					min_overlap: setting(s.minOverlap, MERGE_DEFAULTS.minOverlap),
					voxel: setting(s.voxel, MERGE_DEFAULTS.voxel),
					resolution: setting(s.resolution, MERGE_DEFAULTS.resolution)
				}
			});
		} catch (err) {
			this.setError("Couldn't start", message(err));
			return;
		}
		// A new map: the old one's levelling and measurements don't fit it.
		tools.clear();
		view.setLevel(null);
		this.#logCount = 0;
		this.log = '';
		this.mergeBar = 0;
		this.progressShown = true;
		this.finishError = null;
		this.job = { state: 'running', task: 'merge' };
		this.#poll();
	}

	async cancel(fromFinish = false) {
		try {
			await api(`jobs/${this.jobId}/cancel`, { method: 'POST' });
		} catch (err) {
			this.#fail(fromFinish, 'Cancel failed', message(err));
		}
	}

	// Follow the job until its task ends, or another job takes its place (an edit, a merge's).
	async #poll() {
		if (this.#polling) return;
		const run = (this.#polling = ++this.#polls);
		const current = () => run === this.#polling;
		try {
			for (;;) {
				const s = await apiJson<JobT>(`jobs/${this.jobId}?since=${this.#logCount}`);
				if (!current()) return;
				const lines = s.log ?? [];
				if (isMerge(s)) {
					if (lines.length) this.log += lines.join('\n') + '\n';
					this.mergeBar = s.progress ?? 0;
				} else {
					if (lines.length) this.finishMsg = lines[lines.length - 1];
					this.finishBar = s.progress ?? 0;
				}
				this.#logCount = s.log_total ?? 0;
				this.job = s;
				if (s.state !== 'running') {
					await this.#settle(() => this.#finished(s));
					break;
				}
				await sleep(400);
				if (!current()) return;
			}
		} catch (err) {
			if (!current()) return;
			this.job = { state: 'idle' };
			this.setError('Lost contact', message(err));
		} finally {
			if (current()) {
				this.#polling = 0;
				this.#nameIfNeeded();
			}
		}
	}

	async #settle(load: () => Promise<void>) {
		this.#settling++;
		try {
			await load();
		} finally {
			this.#settling--;
		}
	}

	#showFailure(s: JobT) {
		if (isMerge(s))
			this.setError(s.result ? 'Something went wrong' : "Can't merge these files", s.error);
		else this.setFinishError(FAILED[s.task!] || 'Something went wrong', s.error);
	}

	async #finished(s: JobT) {
		if (s.state === 'failed') return this.#showFailure(s);
		if (s.state !== 'done') return;
		if (isMerge(s)) {
			this.resultShown = true;
			this.finalName = defaultName();
			if (s.view && this.onScreen) await this.#loadStage(s, false);
		} else if (s.task === 'drop' || s.task === 'area' || s.task === 'cut') {
			if (this.onScreen) await this.#loadStage(s, true);
		} else if (s.task === 'walls') {
			if (!this.onScreen) return;
			await this.#load(() => this.#showMesh(() => this.onScreen));
			view.setShow('walls');
		} else if (s.task === 'save') {
			this.savedAs = this.#steps;
			this.finalName = defaultName();
		}
	}

	#nameIfNeeded() {
		if (this.stage && !this.finalName) this.finalName = defaultName();
	}

	// One at a time, so that the latest is what's left showing: a step can end while the map it
	// began from is still loading (back on the merge page).
	#load(show: () => Promise<void>) {
		return (this.#loading = this.#loading.then(show));
	}

	// Not once its page is left (`current`): the next one's view would show it.
	#loadStage(s: JobT, keepView: boolean, current = () => this.onScreen) {
		return this.#load(async () => {
			try {
				if (!(await showPoints(`jobs/${this.jobId}`, keepView, current))) return;
				if (currentStage(s)?.walls.length) await this.#showMesh(current);
				else view.clearMesh();
			} catch (err) {
				this.setError("Couldn't show the map", message(err));
			}
		});
	}

	async #showMesh(current: () => boolean) {
		try {
			await showWalls(`jobs/${this.jobId}`, current);
		} catch (err) {
			this.setFinishError("Couldn't show the walls", message(err));
		}
	}

	// The merge page's earlier merge on reload, or the one in hand back from another page.
	async restore() {
		if (this.jobId) {
			this.#useJob(this.jobId);
			if (this.job.view) await this.#loadStage(this.job, false); // under a running step too
			if (this.job.state === 'running') this.#poll();
			return;
		}
		const aside = this.#aside.get(MERGE);
		const id = aside?.id ?? readHash().get('job');
		if (!id || !/^[A-Za-z0-9_-]+$/.test(id)) return;
		let s: JobT;
		try {
			s = await apiJson<JobT>(`jobs/${id}`);
		} catch {
			this.#aside.delete(MERGE);
			replaceState(location.pathname, {}); // from an earlier run of the server
			return;
		}
		if (!this.onScreen || this.jobId) return; // the page was left, or files dropped, meanwhile
		this.#aside.delete(MERGE);
		this.savedAs = aside?.savedAs ?? null;
		this.finalName = aside?.finalName ?? '';
		this.#useJob(id);
		this.job = s;
		this.files =
			aside?.files ??
			(s.files ?? []).map((f): FileItemT => ({ ...f, status: 'ready', progress: 1, msg: '' }));
		if (this.pending) this.#pumpUploads();
		if (s.result) this.resultShown = true;
		if (s.state === 'running') {
			if (isMerge(s)) this.progressShown = true;
			else if (s.view) await this.#loadStage(s, false); // the map so far, under the running step
			this.#poll();
			return;
		}
		if (s.view) await this.#loadStage(s, false);
		if (s.state === 'failed') this.#showFailure(s);
		this.#nameIfNeeded();
	}

	// Finish a scan from the library: clean it up, make its walls, level it, mark it, and save the
	// result as a new scan (the original is never changed). Its page shows it already. Carries on
	// with its edit, if one was begun; nothing changes once `current` says the page was left.
	async edit(d: ScanDetailT, current: () => boolean) {
		if (await this.#resume(d.id, current)) return;
		const r = await apiJson<{ id: string; suggested: string }>(`library/${d.id}/edit`, {
			method: 'POST'
		});
		const s = await apiJson<JobT>(`jobs/${r.id}`);
		if (!current()) return;
		this.#putAside();
		this.#of = d.id;
		this.jobId = r.id;
		this.job = s;
		this.carriedWalls = s.stages?.[0]?.walls.length ?? 0;
		this.#logCount = s.log_total ?? 0;
		this.finalName = r.suggested;
		this.cave = d.cave ?? '';
		this.notes = d.notes ?? '';
	}

	// Whether an edit of this scan was begun, to carry on with.
	began(scanId: string) {
		return this.#of === scanId || this.#aside.has(scanId);
	}

	// Back to the edit begun of this scan (from the Publish page, another scan's edit…), with the
	// map as it now stands. False when there's none, or the server has forgotten it (restarted).
	async #resume(scanId: string, current: () => boolean): Promise<boolean> {
		const aside = this.#aside.get(scanId);
		const id = this.#of === scanId ? this.jobId : aside?.id;
		if (!id) return false;
		let s: JobT;
		try {
			s = await apiJson<JobT>(`jobs/${id}`);
		} catch {
			if (this.#of === scanId) this.#reset();
			this.#aside.delete(scanId);
			return false;
		}
		if (!current()) return true;
		if (aside) {
			this.#putAside();
			this.#aside.delete(scanId);
			this.#of = scanId;
			this.jobId = id;
			this.finalName = aside.finalName;
			this.carriedWalls = aside.carriedWalls;
			this.savedAs = aside.savedAs;
			this.cave = aside.cave;
			this.notes = aside.notes;
		}
		this.job = s;
		this.#logCount = s.log_total ?? 0;
		if (this.changed) await this.#loadStage(s, true, current);
		if (this.job.state === 'running') this.#poll();
		return true;
	}

	// Back to no job, when an edit is left (for the merge page, or on signing out).
	leaveEdit() {
		if (this.#of !== MERGE) this.#putAside();
	}

	// An edit with nothing to save isn't kept: its scan opens as it is.
	#putAside() {
		const { jobId: id, files, finalName, carriedWalls, savedAs, cave, notes } = this;
		const unsaved = this.#losing;
		const aside = { files, finalName, carriedWalls, savedAs, cave, notes, unsaved };
		if (id && (unsaved || this.#of === MERGE)) this.#aside.set(this.#of, { id, ...aside });
		this.#reset();
	}

	#reset() {
		this.#polling = 0;
		this.#of = MERGE;
		this.jobId = null;
		this.job = { state: 'idle' };
		this.files = [];
		this.carriedWalls = 0;
		this.savedAs = null;
		this.finalName = '';
		this.log = '';
		this.#logCount = 0;
		this.resultShown = this.progressShown = false;
		this.error = this.finishError = null;
	}

	// Whether a reload would lose steps not saved: an edit's, or those of a merge left for one (the
	// merge page's own comes back from the address).
	get losesOnReload() {
		if (this.#of !== MERGE && this.#losing) return true;
		return [...this.#aside.values()].some((a) => a.unsaved);
	}

	get #losing() {
		return this.unsaved || (this.job.state === 'running' && this.job.task !== 'save');
	}

	// Resolves once the step has ended: whether it's done.
	async runStep(step: TaskT, body: object): Promise<boolean> {
		const id = this.jobId;
		if (this.busy) return false;
		this.finishError = null;
		this.error = null;
		try {
			await api(`jobs/${id}/${step}`, { method: 'POST', json: body });
		} catch (err) {
			this.setFinishError(FAILED[step] || "Couldn't start", message(err));
			return false;
		}
		this.#logCount = 0;
		this.finishMsg = 'Starting…';
		this.finishBar = 0;
		this.job = { ...this.job, state: 'running', task: step };
		await this.#poll();
		return this.jobId === id && this.job.state === 'done';
	}

	async undo() {
		if (this.busy) return;
		this.finishError = null;
		await this.#settle(async () => {
			try {
				await api(`jobs/${this.jobId}/undo`, { method: 'POST' });
				const s = await apiJson<JobT>(`jobs/${this.jobId}?since=${this.#logCount}`);
				this.#logCount = s.log_total ?? 0;
				this.job = s;
				await this.#loadStage(s, true);
			} catch (err) {
				this.setFinishError("Couldn't undo", message(err));
			}
		});
	}

	saveFinal() {
		const name = this.finalName.trim().replace(/\s+/g, '_');
		this.finalName = name;
		if (!NAME.test(name)) {
			this.setFinishError(
				"Can't use that name",
				'Use letters, digits, - _ and . only, starting with a letter or digit.'
			);
			return;
		}
		this.runStep('save', {
			name,
			level: view.level,
			cave: this.source ? this.cave : '',
			notes: this.source ? this.notes : ''
		});
	}

	async reveal(what: 'merge' | 'final') {
		try {
			await api(`jobs/${this.jobId}/reveal`, {
				method: 'POST',
				json: what === 'final' ? { what } : undefined
			});
		} catch (err) {
			this.#fail(what === 'final', "Couldn't open the folder", message(err));
		}
	}
}

export const session = new Session();

// A map's points from the local server (`at`: its job, or its scan in the library), shown unless
// `current` says it was left meanwhile. Whether they were shown.
export async function showPoints(at: string, keepView: boolean, current = () => true) {
	const header = await apiJson<ViewHeaderT>(`${at}/view.json`);
	const points = await apiBuffer(`${at}/view.bin`);
	if (!current()) return false;
	view.show(header, points, keepView);
	return true;
}

// Likewise its walls.
export async function showWalls(at: string, current = () => true) {
	const header = await apiJson<MeshHeaderT>(`${at}/mesh.json`);
	const mesh = await apiBuffer(`${at}/mesh.bin`);
	if (!current()) return false;
	view.setMesh(header, mesh);
	return true;
}

if (typeof window !== 'undefined')
	addEventListener('beforeunload', (e) => {
		if (session.losesOnReload) e.preventDefault(); // the browser asks first
	});
