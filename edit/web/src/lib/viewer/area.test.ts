import { describe, expect, test } from 'bun:test';
import { choose, simplify, type OutlineT } from './area';

const IDENTITY = [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1];
const ALL = { planes: [], shades: [0, 1], shown: null } satisfies Partial<OutlineT>;
const LEFT: OutlineT = {
	...ALL,
	op: 'add',
	matrix: IDENTITY,
	polygon: [
		[-1, -1],
		[0, -1],
		[0, 1],
		[-1, 1]
	]
};

// A point in each half, low and high; the same cases as test_finish.py's.
const POS = Float32Array.from([-0.5, 0, -0.5, -0.5, 0, 0.5, 0.5, 0, -0.5, 0.5, 0, 0.5]);
const DIM = Uint8Array.from([0, 200, 0, 200]);

function chosen(...outlines: OutlineT[]) {
	const marks = new Uint8Array(4);
	let count = 0;
	for (const o of outlines) count = choose(marks, POS, DIM, o);
	expect(count).toBe(marks.reduce((a, b) => a + b, 0));
	return [...marks];
}

describe('choose', () => {
	test('takes in what is inside', () => expect(chosen(LEFT)).toEqual([1, 1, 0, 0]));

	test('leaves what was hidden alone', () => {
		expect(chosen({ ...LEFT, planes: [[0, 0, 1, 0]] })).toEqual([0, 1, 0, 0]);
		expect(chosen({ ...LEFT, shades: [0.5, 1] })).toEqual([0, 1, 0, 0]);
		expect(chosen({ ...LEFT, shown: 1 })).toEqual([1, 0, 0, 0]);
	});

	test('takes away, and turns about', () => {
		expect(chosen(LEFT, { ...LEFT, op: 'take', shown: 1 })).toEqual([0, 1, 0, 0]);
		expect(chosen(LEFT, { ...ALL, op: 'invert' })).toEqual([0, 0, 1, 1]);
	});

	test('nothing behind the camera', () => {
		const behind = [...IDENTITY];
		behind[15] = -1;
		expect(chosen({ ...LEFT, matrix: behind })).toEqual([0, 0, 0, 0]);
	});
});

test('simplify keeps the corners', () => {
	const line: [number, number][] = [];
	for (let i = 0; i <= 10; i++) line.push([i, 0.01 * (i % 2)]);
	for (let i = 1; i <= 10; i++) line.push([10, i]);
	expect(simplify(line, 0.5)).toEqual([
		[0, 0],
		[10, 0],
		[10, 10]
	]);
});
