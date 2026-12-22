// A finger held still on a phone moves the camera forward; anything else it does, doesn't.
import { expect, test } from 'bun:test';
import { HeldFinger } from './fly';

const pointer = (clientX = 0, pointerId = 1) => ({ clientX, clientY: 0, pointerId });

// How far forward it goes in so many seconds, 50 ms a frame, with what it turns about 10 m away.
function hold(finger: HeldFinger, seconds: number) {
	let metres = 0;
	for (let i = 0; i < Math.round(seconds / 0.05); i++) metres += finger.step(0.05, 10);
	return metres;
}

test('goes forward once held a moment, faster the longer it stays, until lifted', () => {
	const finger = new HeldFinger();
	finger.press(pointer(), true);
	expect(hold(finger, 0.25)).toBe(0);
	const first = hold(finger, 0.5);
	expect(first).toBeGreaterThan(0);
	expect(hold(finger, 0.5)).toBeGreaterThan(first);
	finger.release(pointer());
	expect(hold(finger, 1)).toBe(0);
});

test('a finger that strays first is a drag; once going, it may', () => {
	const finger = new HeldFinger();
	finger.press(pointer(), true);
	finger.moveTo(pointer(11));
	expect(hold(finger, 1)).toBe(0);
	finger.release(pointer());

	finger.press(pointer(), true);
	finger.moveTo(pointer(9));
	expect(hold(finger, 1)).toBeGreaterThan(0);
	finger.moveTo(pointer(100));
	expect(hold(finger, 1)).toBeGreaterThan(0);
});

test('two fingers move nothing, nor does the one left of them', () => {
	const finger = new HeldFinger();
	finger.press(pointer(0, 1), true);
	finger.press(pointer(50, 2), true);
	expect(hold(finger, 1)).toBe(0);
	finger.release(pointer(50, 2));
	expect(hold(finger, 1)).toBe(0);
});

test("doesn't start where it may not", () => {
	const finger = new HeldFinger();
	finger.press(pointer(), false);
	expect(hold(finger, 1)).toBe(0);
});
