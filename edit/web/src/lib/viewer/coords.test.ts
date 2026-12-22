import { describe, expect, test } from 'bun:test';
import { Frame, split, upFromPoints, type Vec3T } from './coords.ts';

const close = (a: number[], b: number[], digits = 6) =>
	a.forEach((v, i) => expect(v).toBeCloseTo(b[i], digits));

describe('Frame', () => {
	test('not levelled: map z is view y, about the centre', () => {
		const f = new Frame([10, 20, 5]);
		close(f.toWorld([10, 20, 5]).toArray(), [0, 0, 0]);
		close(f.toWorld([11, 20, 5]).toArray(), [1, 0, 0]); // x stays x
		close(f.toWorld([10, 21, 5]).toArray(), [0, 0, -1]); // map y is into the screen
		close(f.toWorld([10, 20, 7]).toArray(), [0, 2, 0]); // map z is up
		expect(f.levelled).toBe(false);
		expect(f.height([3, 4, 1.5])).toBeCloseTo(1.5);
	});

	test('round trip', () => {
		const f = new Frame([1.5, -2, 0.3], [0.1, -0.2, 0.97]);
		const p: Vec3T = [4.2, -7.1, 2.25];
		close(f.toMap(f.toWorld(p)), p);
	});

	test('levelled: up becomes view y, and heights are along up', () => {
		const tilt = (20 * Math.PI) / 180;
		const up: Vec3T = [Math.sin(tilt), 0, Math.cos(tilt)]; // the rig started tipped 20 degrees
		const f = new Frame([0, 0, 0], up);
		close(f.toWorld(up).toArray(), [0, 1, 0]);
		close(f.levelledOf(up), [0, 0, 1]);
		// A floor point 2 m along the tilted map x is level with the start.
		const floor: Vec3T = [2 * Math.cos(tilt), 0, -2 * Math.sin(tilt)];
		expect(f.height(floor)).toBeCloseTo(0);
		expect(f.toWorld(floor).y).toBeCloseTo(0);
		// The smallest rotation keeps the heading: map y (across the tilt) stays put.
		close(f.levelledOf([0, 1, 0]), [0, 1, 0]);
	});

	test('directions turn as points do, without moving with the centre', () => {
		const f = new Frame([1.5, -2, 0.3], [0.1, -0.2, 0.97]);
		const d: Vec3T = [0.3, -0.4, 2];
		const origin = f.toWorld([0, 0, 0]);
		close(f.dirToWorld(d).toArray(), f.toWorld(d).sub(origin).toArray());
		close(f.dirToMap(f.dirToWorld(d)), d);
	});

	test('world y is height less the centre height', () => {
		const f = new Frame([3, 1, 2], [0, 0.6, 0.8]);
		const p: Vec3T = [5, -1, 4];
		expect(f.toWorld(p).y).toBeCloseTo(f.height(p) - f.centreHeight);
	});
});

describe('split', () => {
	test('only the straight distance until levelled', () => {
		const s = split([0, 0, 0], [3, 0, 4], new Frame([0, 0, 0]));
		expect(s.length).toBeCloseTo(5);
		expect(s.level).toBeNull();
	});

	test('level and vertical parts when levelled', () => {
		const s = split([0, 0, 0], [3, 0, 4], new Frame([0, 0, 0], [0, 0, 1]));
		expect(s.level).toBeCloseTo(3);
		expect(s.vertical).toBeCloseTo(4);
	});
});

describe('upFromPoints', () => {
	test('a tilted floor gives its normal, pointing up', () => {
		const r = upFromPoints(
			[
				[0, 0, 0],
				[1, 0, 0.1],
				[0, 1, 0]
			],
			[0, 0, 1]
		);
		if (!('up' in r) || !r.up) throw new Error('expected an up');
		const len = Math.hypot(1, 0.1);
		close(r.up, [-0.1 / len, 0, 1 / len]);
		expect(r.tilt).toBeCloseTo((Math.atan(0.1) * 180) / Math.PI, 3);
	});

	test('clockwise picks still point up', () => {
		const r = upFromPoints(
			[
				[0, 0, 0],
				[0, 1, 0],
				[1, 0, 0]
			],
			[0, 0, 1]
		);
		if (!('up' in r) || !r.up) throw new Error('expected an up');
		close(r.up, [0, 0, 1]);
	});

	test('refuses points too close or in a line', () => {
		const near = upFromPoints(
			[
				[0, 0, 0],
				[0.05, 0, 0],
				[0, 1, 0]
			],
			[0, 0, 1]
		);
		expect(near.error).toContain('too close');
		const line = upFromPoints(
			[
				[0, 0, 0],
				[1, 0, 0],
				[2, 0.01, 0]
			],
			[0, 0, 1]
		);
		expect(line.error).toContain('in a line');
	});
});
