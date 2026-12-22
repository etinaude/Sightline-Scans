import { afterEach, expect, test } from 'bun:test';
import { emptyInfo, type InfoT } from './info.ts';
import { drafts, type InfoSourceT } from './info.svelte.ts';
import type { InfoAnswerT } from './types/types.ts';

const realFetch = globalThis.fetch;
afterEach(() => void (globalThis.fetch = realFetch));

const saved = (info: Partial<InfoT> = {}): InfoSourceT => ({
	name: 'scan1',
	cave: info.cave ?? null,
	notes: null,
	info: { ...emptyInfo(), ...info },
	info_photo: null,
	info_cover: null,
	info_files: [],
	info_writable: true,
	info_problem: null
});

// The local server's /info for one scan, which trims what it's sent as info.py does. `sent` gets
// each PUT's body; `slow`, if given, is waited for before answering one.
function server({ sent = [] as Partial<InfoT>[], slow = async () => {} } = {}) {
	let state = saved();
	globalThis.fetch = (async (_url: string, req?: RequestInit) => {
		if (req?.method === 'PUT') {
			await slow();
			const body = JSON.parse(req.body as string) as InfoT;
			sent.push(body);
			state = saved({ ...body, cave: body.cave?.trim(), description: body.description.trim() });
		}
		return Response.json({ ...state, tags: [] } satisfies InfoAnswerT);
	}) as typeof fetch;
}

test('a save leaves the text as typed, to go on from its last space or new line', async () => {
	const sent: Partial<InfoT>[] = [];
	server({ sent });
	const d = drafts.get('typing', saved());
	d.cave = 'Somerset ';
	d.description = 'A house.\n';
	await drafts.flush('typing');
	expect(sent).toHaveLength(1);
	expect(sent[0]).toMatchObject({ cave: 'Somerset', description: 'A house.' });
	expect(drafts.all.typing).toMatchObject({ cave: 'Somerset ', description: 'A house.\n' });
	expect(drafts.dirty('typing')).toBe(false);
});

test('a change made while it saves is kept, and saved next', async () => {
	const sent: Partial<InfoT>[] = [];
	const d = drafts.get('meanwhile', saved());
	server({
		sent,
		slow: async () => {
			if (sent.length) return;
			d.description = 'Wet, and cold';
			drafts.changed('meanwhile', () => {});
		}
	});
	d.description = 'Wet';
	drafts.changed('meanwhile', () => {});
	await drafts.flush('meanwhile');
	expect(drafts.all.meanwhile.description).toBe('Wet, and cold');
	expect(drafts.dirty('meanwhile')).toBe(true);
	await drafts.flush('meanwhile');
	expect(sent.map((s) => s.description)).toEqual(['Wet', 'Wet, and cold']);
	expect(drafts.dirty('meanwhile')).toBe(false);
});
