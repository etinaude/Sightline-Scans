import { beforeEach, expect, test } from 'bun:test';
import { session } from './session.svelte.ts';
import type { FileItemT, JobT, ScanDetailT, TaskT } from './types/types.ts';

// Two scans of each test's own, as the session keeps the edits begun: scan1 and scan2, then
// scan3 and scan4…
let scans = 0;
let scan: ScanDetailT;
let other: ScanDetailT;
const newScan = () => ({ id: `scan${++scans}`, cave: null, notes: null }) as unknown as ScanDetailT;
const here = () => true; // its page is still open

// The local server: its jobs, and what was asked of it. Editing scan1 starts job scan1-edit.
let jobs: Record<string, JobT>;
let asked: string[];
let answering: (path: string) => Promise<unknown>; // may wait

globalThis.fetch = (async (url: string, req?: RequestInit) => {
	const path = url.replace('/api/', '').replace(/\?.*/, '');
	asked.push(`${req?.method} ${path}`);
	await answering(path);
	const edited = path.match(/^library\/(\w+)\/edit$/)?.[1];
	if (edited) return Response.json({ id: `${edited}-edit`, suggested: `${edited}_2` });
	const job = jobs[path.replace('jobs/', '')];
	return job ? Response.json(job) : Response.json({ error: 'Not found' }, { status: 404 });
}) as typeof fetch;

const merged: JobT = {
	state: 'done',
	task: 'merge',
	result: { labels: ['a', 'b'] },
	stages: [{ kind: 'merge', info: null, walls: [] }]
};
const edit = ({ id }: ScanDetailT) => `${id}-edit`; // its job
const file = (id: string, status: FileItemT['status']): FileItemT => ({
	id,
	label: id,
	size: 1,
	status,
	progress: 1,
	msg: ''
});

beforeEach(() => {
	[scan, other] = [newScan(), newScan()];
	jobs = { m1: merged };
	for (const s of [scan, other])
		jobs[edit(s)] = { ...merged, source: { id: s.id, name: s.id, kind: 'final' } };
	asked = [];
	answering = async () => {};
	session.leaveEdit(); // the test before's
	session.onScreen = true;
	session.jobId = 'm1';
	session.job = merged;
	session.files = [file('a', 'ready'), file('b', 'ready')];
});

test('a merge is still there after a scan from the library was edited', async () => {
	session.finalName = 'my_merge';
	await session.edit(scan, here);
	expect(session).toMatchObject({ jobId: edit(scan), finalName: `${scan.id}_2` });
	expect(session.files).toHaveLength(0);
	session.leaveEdit(); // as the merge page opens
	await session.restore();
	expect(session).toMatchObject({
		jobId: 'm1',
		source: null,
		resultShown: true,
		finalName: 'my_merge'
	});
	expect(session.files.map((f) => f.id)).toEqual(['a', 'b']);
});

test('a merge still running is not taken for the edit started meanwhile', async () => {
	jobs.m1 = session.job = { state: 'running', task: 'merge' };
	await session.restore(); // follows it
	await session.edit(scan, here);
	jobs.m1 = merged;
	await Bun.sleep(500); // past the next time it asks
	expect(session).toMatchObject({
		jobId: edit(scan),
		finalName: `${scan.id}_2`,
		resultShown: false
	});
	expect(session.source?.id).toBe(scan.id);
});

test('an edit whose page was left before it started does not take the place of a merge', async () => {
	await session.edit(scan, () => false);
	expect(session).toMatchObject({ jobId: 'm1', source: null });
});

test('an edit is carried on with, after another scan and the merge page too', async () => {
	await session.edit(scan, here);
	session.finalName = 'my_name';
	jobs[edit(scan)].stages = [...merged.stages!, { kind: 'strays', info: null, walls: [] }];
	await session.edit(scan, here);
	expect(session.changed).toBe(true);
	await session.edit(other, here);
	expect(session).toMatchObject({ jobId: edit(other), changed: false, losesOnReload: true });
	session.leaveEdit();
	await session.restore();
	expect(session.jobId).toBe('m1');
	asked = [];
	await session.edit(scan, here);
	expect(session).toMatchObject({ jobId: edit(scan), finalName: 'my_name', changed: true });
	expect(asked[0]).toBe(`GET jobs/${edit(scan)}`); // not a new one
});

test('an edit with nothing done is not kept once it is left', async () => {
	await session.edit(scan, here);
	expect(session.began(scan.id)).toBe(true);
	await session.edit(other, here);
	expect(session.began(scan.id)).toBe(false);
});

test('no step starts while what Undo left is loading', async () => {
	await session.edit(scan, here);
	jobs[`${edit(scan)}/undo`] = merged;
	answering = async (path) => {
		if (path === `jobs/${edit(scan)}/view.json`) await session.runStep('walls', {});
	};
	await session.undo();
	expect(asked).toContain(`GET jobs/${edit(scan)}/view.json`);
	expect(asked).not.toContain(`POST jobs/${edit(scan)}/walls`);
	expect(session.busy).toBe(false);
});

test('a step done after a save is not saved', async () => {
	await session.edit(scan, here);
	const job = jobs[edit(scan)];
	const step = async (task: TaskT, more: Partial<JobT>) => {
		Object.assign(job, { task, ...more });
		jobs[`${edit(scan)}/${task}`] = job;
		await session.runStep(task, {});
	};
	const strays = { kind: 'strays' as const, info: null, walls: [] };
	await step('drop', { stages: [...merged.stages!, strays] });
	expect(session.unsaved).toBe(true);
	await step('save', { saved: { dir: '/maps/final_1', files: [] } as unknown as JobT['saved'] });
	expect(session.unsaved).toBe(false);
	await step('drop', { stages: [...merged.stages!, strays, strays] });
	expect(session.unsaved).toBe(true);
	expect(session.losesOnReload).toBe(true);
});

test('files of one name are told apart, and keep their type', () => {
	session.files = [];
	const map = new File([], 'map.PCD'); // every session's, picked from two folders
	for (let i = 0; i < 3; i++) session.addFiles([{ file: map, label: map.name }]);
	expect(session.files.map((f) => f.label)).toEqual(['map.PCD', 'map (2).PCD', 'map (3).PCD']);
});
