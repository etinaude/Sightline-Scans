import { expect, test } from 'bun:test';
import { cleanup } from './cleanup.svelte.ts';
import { session } from './session.svelte.ts';
import { tools } from './tools.svelte.ts';

test('a search that could not start does not show what an earlier one found', async () => {
	const asked: string[] = [];
	globalThis.fetch = (async (url: string) => {
		asked.push(url);
		return url.endsWith('/find')
			? Response.json({ error: 'The disk is full' }, { status: 507 })
			: new Response(new Uint8Array([7, 7]));
	}) as typeof fetch;
	session.jobId = 'm1';
	session.job = { state: 'done', task: 'find' };
	tools.setScope('job:m1', true);
	await cleanup.find('strays');
	expect(asked).toEqual(['/api/jobs/m1/find']);
	expect(session.finishError?.text).toBe('The disk is full');
	expect(cleanup).toMatchObject({ kind: null, looking: false });
});

test('Esc leaves another tool while the walls are made', () => {
	session.job = { state: 'running', task: 'walls' };
	expect(cleanup.escape()).toBe(false);
	cleanup.kind = 'ghosts';
	expect(cleanup.escape()).toBe(true);
	expect(cleanup.kind).toBe('ghosts');
});
