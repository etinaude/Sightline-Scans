import { expect, test } from 'bun:test';
import { tools, type MarkerT } from './tools.svelte.ts';
import type { SavedMarkerT, ViewHeaderT } from './types/types.ts';
import { view } from './view.svelte.ts';

const click = (x: number) => view.onClick?.({ map: [x, 0, 0], index: 0 });
const marker = (name: string): MarkerT => ({ id: 1, name, note: '', p: [0, 0, 0], photos: [] });

test('a marker being named keeps its name when moved, but not once let go', () => {
	view.header = {} as ViewHeaderT;
	tools.setScope('scan:named', false, [], { url: String, save: async () => {} });
	tools.use('marker');
	click(1);
	tools.pending!.name = 'Sump';
	click(2);
	expect(tools.pending).toEqual({ p: [2, 0, 0], name: 'Sump' });
	tools.escape();
	click(3);
	expect(tools.pending).toEqual({ p: [3, 0, 0], name: '' });
	tools.pending!.name = ' Squeeze ';
	tools.addMarker();
	expect(tools.markers).toEqual([{ id: 1, name: 'Squeeze', note: '', p: [3, 0, 0], photos: [] }]);
	expect(tools.pending).toBeNull();
});

test('markers changed while they were being kept are kept, though another map is opened', async () => {
	const kept: string[] = [];
	let answer = () => {};
	const store = {
		url: (name: string) => name,
		save: async (markers: SavedMarkerT[]) => {
			kept.push(markers.map((m) => m.name).join());
			await new Promise<void>((resolve) => (answer = resolve));
		}
	};
	tools.setScope('scan:a', false, [marker('Duck')], store);
	tools.renameMarker(1, 'Sump');
	tools.renameMarker(1, 'Sump 1');
	tools.renameMarker(1, 'Sump 2'); // only the latest is kept of those that waited
	expect(tools.saving).toBe(true);
	tools.setScope('scan:b', false);
	answer();
	await Bun.sleep(0);
	expect(kept).toEqual(['Sump', 'Sump 2']);
	expect(tools.saving).toBe(false); // the map open now has nothing to keep
	answer();
});
