// The map's points as the shaders are told of them: how many are shown, and which are marked.
import { describe, expect, test } from 'bun:test';
import { Vector3, type BufferAttribute } from 'three';
import type { ViewHeaderT } from '#lib/types/types.ts';
import { MapPoints } from './points';
import { sharedUniforms } from './shaders';

// n points 1 m apart up z, their intensity and fit bytes their number, all of scan 1.
function make(n: number) {
	const buf = new ArrayBuffer(n * 15);
	const pos = new Float32Array(buf, 0, n * 3);
	for (let i = 0; i < n; i++) pos[3 * i + 2] = i;
	const bytes = Uint8Array.from({ length: n }, (_, i) => i);
	new Uint8Array(buf, n * 12, n).set(bytes);
	new Uint8Array(buf, n * 13, n).fill(1);
	new Uint8Array(buf, n * 14, n).set(bytes);
	const u = sharedUniforms();
	const header = { shown: n, fit: {} } as ViewHeaderT;
	return { u, points: new MapPoints(header, buf, u, []) };
}

describe('MapPoints', () => {
	test('shows the first so many while the scan plays, the newest of them brighter', () => {
		const { u, points } = make(200);
		points.reveal(100.4);
		expect(points.shown).toBe(100);
		expect(points.object.geometry.drawRange.count).toBe(100);
		expect(u.uReveal.value).toBe(100);
		expect(u.uFresh.value).toBeGreaterThan(0);
		points.reveal(1000);
		expect(points.shown).toBe(200);
		expect(u.uFresh.value).toBe(0);
		points.reveal(null);
		expect(points.shown).toBeNull();
		expect(points.object.geometry.drawRange.count).toBe(Infinity);
	});

	test('uploads marks changed in place again, and forgets them on null', () => {
		const { u, points } = make(10);
		const marks = new Uint8Array(10);
		points.mark(marks);
		const attribute = points.object.geometry.getAttribute('marked') as BufferAttribute;
		const uploaded = attribute.version;
		marks[3] = 1;
		points.mark(marks);
		expect(points.object.geometry.getAttribute('marked')).toBe(attribute);
		expect(attribute.version).toBeGreaterThan(uploaded);
		expect(u.uMarking.value).toBe(true);
		points.mark(null);
		expect(points.object.geometry.getAttribute('marked')).toBeUndefined();
		expect(u.uMarking.value).toBe(false);
	});

	test('new points start whole and unmarked, whatever the last ones were', () => {
		const { u, points } = make(10);
		points.reveal(5);
		points.mark(new Uint8Array(10));
		new MapPoints({ shown: 1 } as ViewHeaderT, new ArrayBuffer(14), u, []);
		expect(u.uFresh.value).toBe(0);
		expect(u.uMarking.value).toBe(false);
	});

	test('tells the range of heights along up, and what it knows of a point', () => {
		const { points } = make(101);
		expect(points.heights(new Vector3(0, 0, 1))).toEqual({
			lowest: 0,
			low: 2,
			high: 98,
			highest: 100
		});
		expect(points.heights(new Vector3(0, 0, -1)).lowest).toBe(-100);
		expect(points.info(51)).toEqual({ intensity: 0.2, source: 1, fit: 51 });
		expect(points.info(101)).toBeNull();
	});
});
