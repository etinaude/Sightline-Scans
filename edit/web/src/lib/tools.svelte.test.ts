import { expect, test } from 'bun:test';
import { tools } from './tools.svelte.ts';
import type { ViewHeaderT } from './types/types.ts';
import { view } from './view.svelte.ts';

const click = (x: number) => view.onClick?.({ map: [x, 0, 0], index: 0 });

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
