import { describe, expect, test } from 'bun:test';
import {
	cmText,
	estimate,
	SPACING,
	SPACING_MAX,
	SPACING_MIN,
	startSpacing,
	toSpacing
} from './spacing.ts';

describe('toSpacing', () => {
	test('to the millimetre, as publish.py takes it', () => {
		expect(toSpacing(2.5)).toBe(2.5);
		expect(toSpacing(2.54)).toBe(2.5);
		expect(toSpacing(2.56)).toBe(2.6);
		expect(toSpacing(7)).toBe(7);
	});

	test('kept within the range; not a number is null', () => {
		expect(toSpacing(0.1)).toBe(SPACING_MIN);
		expect(toSpacing(0)).toBe(SPACING_MIN);
		expect(toSpacing(-3)).toBe(SPACING_MIN);
		expect(toSpacing(250)).toBe(SPACING_MAX);
		expect(toSpacing(NaN)).toBeNull();
		expect(toSpacing(Infinity)).toBeNull();
	});
});

test('startSpacing: as published, or the default for an older scan', () => {
	expect(startSpacing(2.5)).toBe(2.5);
	expect(startSpacing(undefined)).toBe(SPACING);
	expect(startSpacing(0)).toBe(SPACING);
	expect(startSpacing(0.25)).toBe(SPACING); // not one publish.py takes
});

test('cmText: whole centimetres without a point', () => {
	expect(cmText(5)).toBe('5 cm');
	expect(cmText(2.5)).toBe('2.5 cm');
	expect(cmText(0.30000000000000004)).toBe('0.3 cm');
});

describe('estimate', () => {
	// As a cave scan goes: about 1 / spacing², flattening at the fine end.
	const options = [
		{ spacing: 2, points: 800_000 },
		{ spacing: 5, points: 150_000 },
		{ spacing: 10, points: 40_000 }
	];

	test('a spacing counted already: its count', () => {
		expect(estimate(options, 5, 1e9)).toBe(150_000);
	});

	test('between two counted: on the line through them, on a log-log scale', () => {
		const n = estimate(options, 7, 1e9)!;
		expect(n).toBeLessThan(150_000);
		expect(n).toBeGreaterThan(40_000);
		const slope = Math.log(40_000 / 150_000) / Math.log(10 / 5);
		expect(n).toBe(Math.round(150_000 * (7 / 5) ** slope));
	});

	test('past the ends: along the nearest two', () => {
		const fine = Math.log(150_000 / 800_000) / Math.log(5 / 2);
		expect(estimate(options, 1, 1e9)).toBe(Math.round(800_000 * (1 / 2) ** fine));
		const coarse = Math.log(40_000 / 150_000) / Math.log(10 / 5);
		expect(estimate(options, 20, 1e9)).toBe(Math.round(150_000 * (20 / 5) ** coarse));
	});

	test('never more than the scan has', () => {
		expect(estimate(options, 0.5, 1_000_000)).toBe(1_000_000);
		expect(estimate([{ spacing: 5, points: 9 }], 5, 3)).toBe(3);
	});

	test('one count: as 1 / spacing²; none (or only empty ones): null', () => {
		expect(estimate([{ spacing: 5, points: 1000 }], 10, 1e9)).toBe(250);
		expect(estimate([], 5, 1e9)).toBeNull();
		expect(estimate([{ spacing: 5, points: 0 }], 5, 1e9)).toBeNull();
	});

	test('in any order', () => {
		expect(estimate([...options].reverse(), 7, 1e9)).toBe(estimate(options, 7, 1e9));
	});
});
