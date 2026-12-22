// Riding along with the scanner: where the camera goes, and which way it looks.
import { describe, expect, test } from 'bun:test';
import { PerspectiveCamera, Vector3 } from 'three';
import { Ride } from './ride';

const AHEAD = new Vector3(0, 0, 1);
const LEFT = new Vector3(1, 0, 0); // of ahead, with y up
const pointer = (clientX = 0, clientY = 0, pointerId = 1) => ({ clientX, clientY, pointerId });
const at = (z: number) => new Vector3(0, 0, z);

// A ride on a camera that looked ahead, moved on a frame (16 ms) at a time.
function setUp(dir = AHEAD) {
	const camera = new PerspectiveCamera();
	const ride = new Ride(dir);
	const run = (seconds: number) => {
		let moved = false;
		for (let t = 0; t < seconds; t += 0.016) moved = ride.move(camera, 0.016);
		return moved;
	};
	// The scanner walks on at 1 m/s, from z.
	const walk = (z: number, seconds: number) => {
		for (let t = 0; t < seconds; t += 0.016) {
			ride.follow(at(z + t), AHEAD);
			ride.move(camera, 0.016);
		}
	};
	const looking = () => camera.getWorldDirection(new Vector3());
	const degrees = (v: Vector3) => (looking().angleTo(v) * 180) / Math.PI;
	return { camera, ride, run, walk, looking, degrees };
}

describe('Ride', () => {
	test('waits for the scanner, then starts at it, looking the way it goes', () => {
		const { camera, ride, run, degrees } = setUp();
		expect(run(0.1)).toBe(false);
		ride.follow(at(100), LEFT);
		expect(run(0.016)).toBe(true);
		expect(camera.position.z).toBeCloseTo(100);
		expect(degrees(LEFT)).toBeCloseTo(0);
		expect(run(0.1)).toBe(false); // it's there
	});

	test('eases after the scanner, but goes at once when it jumps', () => {
		const { camera, ride, run } = setUp();
		ride.follow(at(0), AHEAD);
		ride.follow(at(1), AHEAD);
		run(0.1);
		expect(camera.position.z).toBeGreaterThan(0.5);
		expect(camera.position.z).toBeLessThan(0.8);
		run(1);
		expect(camera.position.z).toBeCloseTo(1, 3);
		ride.follow(at(50), AHEAD);
		run(0.016);
		expect(camera.position.z).toBeCloseTo(50);
	});

	test('turns the short way round', () => {
		const { ride, run, looking } = setUp();
		const heading = (yaw: number) => new Vector3(Math.sin(yaw), 0, Math.cos(yaw));
		ride.follow(at(0), heading(Math.PI - 0.1));
		ride.follow(at(0), heading(Math.PI + 0.1));
		run(0.2);
		expect(looking().z).toBeLessThan(-0.99); // not round by way of +z
	});

	test('tips half as far as the slope, and keeps its heading straight up a shaft', () => {
		const { ride, run, looking } = setUp();
		ride.follow(at(0), new Vector3(1, 1, 0));
		run(0.016);
		expect(looking().y / looking().x).toBeCloseTo(0.5);
		ride.follow(at(0), new Vector3(0, 1, 0));
		run(3);
		expect(Math.atan2(looking().x, looking().z)).toBeCloseTo(Math.PI / 2);
		expect(looking().y).toBeGreaterThan(0.95);
		expect(looking().y).toBeLessThan(1); // never quite straight up
	});

	test('stays turned by a drag while paused, and eases back ahead while it plays', () => {
		const { ride, run, walk, degrees } = setUp();
		ride.follow(at(0), AHEAD);
		ride.press(pointer(0, 0));
		ride.dragTo(pointer(100, 0)); // the picture pulled right: looking left
		ride.release(pointer());
		run(5);
		expect(degrees(AHEAD)).toBeCloseTo((0.4 * 180) / Math.PI);
		expect(degrees(LEFT)).toBeLessThan(90);
		walk(0, 3);
		expect(degrees(AHEAD)).toBeLessThan(1);
	});

	test('holds a dragged view a moment before easing back', () => {
		const { ride, walk, degrees } = setUp();
		walk(0, 0.1);
		ride.press(pointer(0, 0));
		ride.dragTo(pointer(100, 0));
		walk(0.1, 3); // the finger still down
		const turned = degrees(AHEAD);
		expect(turned).toBeGreaterThan(20);
		ride.release(pointer());
		walk(3.1, 1.4);
		expect(degrees(AHEAD)).toBeCloseTo(turned);
		walk(4.5, 2);
		expect(degrees(AHEAD)).toBeLessThan(1);
	});

	test('a drag past straight down turns back at once', () => {
		const { ride, run, looking } = setUp();
		ride.follow(at(0), AHEAD);
		ride.press(pointer(0, 0));
		ride.dragTo(pointer(0, -10000));
		run(0.016);
		const lowest = looking().y;
		expect(lowest).toBeLessThan(-0.95);
		ride.dragTo(pointer(0, -9900));
		run(0.016);
		expect(looking().y).toBeGreaterThan(lowest + 0.05);
	});

	test('follows one finger of two, the last put down', () => {
		const { ride, run, degrees } = setUp();
		ride.follow(at(0), AHEAD);
		ride.press(pointer(0, 0, 1));
		ride.press(pointer(300, 0, 2));
		ride.dragTo(pointer(1, 0, 1));
		ride.dragTo(pointer(301, 0, 2));
		ride.release(pointer(1, 0, 1));
		ride.dragTo(pointer(400, 0, 2));
		run(0.016);
		expect(degrees(AHEAD)).toBeCloseTo((0.4 * 180) / Math.PI);
	});
});
