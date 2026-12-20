import { describe, expect, test } from 'bun:test';
import type { ViewHeaderT } from '#lib/types/types.ts';
import { clock, headingAt, readRoute, routeAt, routeSegments, segmentsTo } from './route.ts';

// Four rows: walking 0 -> 2 m along x over 2 s, then (another part, a merge's next scan) at 10 m.
function sample() {
	const shown = 10;
	const k = 4;
	const offset = shown * 15 + 2; // after the points' bytes, rounded up to a multiple of 4
	const buf = new ArrayBuffer(offset + 20 * k);
	new Float32Array(buf, offset, 3 * k).set([0, 0, 0, 1, 0, 0, 2, 0, 0, 10, 0, 0]);
	new Float32Array(buf, offset + 12 * k, k).set([0, 1, 2, 2.5]);
	new Uint32Array(buf, offset + 16 * k, k).set([2, 4, 4, 10]);
	const header = {
		shown,
		path: { count: k, breaks: [3], start: 0, end: 2.5, offset }
	} as unknown as ViewHeaderT;
	return { header, buf };
}

describe('the scanner path', () => {
	test('is read from view.bin where the header says', () => {
		const { header, buf } = sample();
		const route = readRoute(header, buf)!;
		expect([...route.time]).toEqual([0, 1, 2, 2.5]);
		expect([...route.counts]).toEqual([2, 4, 4, 10]);
		expect(route.breaks.has(3)).toBe(true);
		expect(readRoute({ ...header, path: null }, buf)).toBeNull();
		expect(readRoute(header, buf.slice(0, 100))).toBeNull(); // cut short
	});

	test('is drawn as pieces, not across the gap between parts', () => {
		const { header, buf } = sample();
		const { positions, ends } = routeSegments(readRoute(header, buf)!);
		expect([...ends]).toEqual([1, 2]);
		expect([...positions]).toEqual([0, 0, 0, 1, 0, 0, 1, 0, 0, 2, 0, 0]);
		expect(segmentsTo(ends, 0)).toBe(0);
		expect(segmentsTo(ends, 1)).toBe(1);
		expect(segmentsTo(ends, 3)).toBe(2);
	});

	test('says where the scanner was, and how much it had scanned', () => {
		const { header, buf } = sample();
		const route = readRoute(header, buf)!;
		expect(routeAt(route, -1)).toEqual({ time: 0, count: 2, point: [0, 0, 0], row: 0 });
		const half = routeAt(route, 0.5);
		expect(half.point[0]).toBeCloseTo(0.5);
		expect(half.count).toBe(3);
		expect(half.row).toBe(0);
		// Standing still at 2 m from 1 s to 2 s: nothing new.
		expect(routeAt(route, 1.5).count).toBe(4);
		// Between parts: it waits at the end of the first, then is at the start of the next.
		expect(routeAt(route, 2.25).point).toEqual([2, 0, 0]);
		expect(routeAt(route, 9)).toEqual({ time: 2.5, count: 10, point: [10, 0, 0], row: 3 });
	});

	test('times read as a clock', () => {
		expect(clock(0)).toBe('0:00');
		expect(clock(75.4)).toBe('1:15');
		expect(clock(3723)).toBe('1:02:03');
	});

	test('heads the way the scanner went, within its part', () => {
		const { header, buf } = sample();
		const route = readRoute(header, buf)!;
		const [x, y, z] = headingAt(route, 1, 0.5)!;
		expect([x, y, z]).toEqual([1, 0, 0]); // half a metre back to half a metre on
		// At the end of the first part: from a metre and a half back to where it ends.
		expect(headingAt(route, 2)![0]).toBeCloseTo(1.5);
		// The last part is a single row: no way to tell.
		expect(headingAt(route, 2.5)).toBeNull();
	});
});
