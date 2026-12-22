// Moving through the map: flying with the mouse and keys, and on phones, which have none, forward
// with a finger held still.
import * as THREE from 'three';
import { PointerLockControls } from 'three/addons/controls/PointerLockControls.js';
import type { PointerT } from './ride';

const SPRINT = 4; // times as fast, with Shift
const MAX_STEP = 0.1; // seconds a frame moves by at most: no leap after the page has hung
const HOLD = 0.3; // seconds a finger is held still before it moves the camera
const WANDER = 10; // CSS px it may stray in that time before it's a drag, which turns the view

type FlyEventsT = {
	onStart: () => void;
	onStop: () => void;
	onTurn: () => void; // looking round with the mouse
	onRefused: () => void; // by the browser
};

// Its own class for the browser's side of it: the mouse is locked to the canvas only if the browser
// agrees, and given back whenever the user presses Esc; the page gets no keys meanwhile.
export class Fly {
	active = false;
	speed = 2; // metres a second
	private readonly controls: PointerLockControls;
	private readonly listening = new AbortController();
	private readonly keys = new Set<string>(); // held down now, by code

	constructor(
		private readonly camera: THREE.PerspectiveCamera,
		canvas: HTMLCanvasElement,
		private readonly events: FlyEventsT
	) {
		this.controls = new PointerLockControls(camera, canvas);
		this.controls.addEventListener('change', events.onTurn);
		this.controls.addEventListener('lock', () => {
			this.active = true;
			events.onStart();
		});
		this.controls.addEventListener('unlock', () => this.stopped());

		const { signal } = this.listening;
		window.addEventListener('keydown', (e) => this.keyDown(e), { signal });
		window.addEventListener('keyup', (e) => this.keys.delete(e.code), { signal });
		window.addEventListener('blur', () => this.keys.clear(), { signal });
		document.addEventListener('pointerlockerror', events.onRefused, { signal });
	}

	start() {
		this.controls.lock();
	}

	stop() {
		if (!this.active) return;
		this.controls.unlock();
		this.stopped(); // now: the unlock event comes later, once the camera is somewhere else
	}

	// dt seconds on, the way the keys say. Whether that moved the camera.
	move(dt: number) {
		const on = (...codes: string[]) => codes.some((code) => this.keys.has(code));
		const ahead = this.camera.getWorldDirection(new THREE.Vector3());
		const right = new THREE.Vector3().crossVectors(ahead, this.camera.up).normalize();
		const way = new THREE.Vector3();
		if (on('KeyW', 'ArrowUp')) way.add(ahead);
		if (on('KeyS', 'ArrowDown')) way.sub(ahead);
		if (on('KeyD', 'ArrowRight')) way.add(right);
		if (on('KeyA', 'ArrowLeft')) way.sub(right);
		if (on('KeyE', 'Space')) way.y += 1;
		if (on('KeyQ', 'KeyC')) way.y -= 1;
		if (way.lengthSq() === 0) return false;
		const speed = this.speed * (on('ShiftLeft', 'ShiftRight') ? SPRINT : 1);
		this.camera.position.addScaledVector(way.normalize(), speed * Math.min(dt, MAX_STEP));
		return true;
	}

	dispose() {
		this.stop();
		this.listening.abort();
		this.controls.dispose();
	}

	private keyDown(e: KeyboardEvent) {
		if (!this.active) return;
		this.keys.add(e.code);
		e.preventDefault(); // Space must not press the focused button, and so on
	}

	private stopped() {
		if (!this.active) return;
		this.active = false;
		this.keys.clear();
		this.events.onStop();
	}
}

// Its own class because it has to know each finger on the screen: only one alone is held to move,
// as two are a pinch or a pan.
export class HeldFinger {
	private readonly touches = new Set<number>(); // by pointer id
	private finger: { at: PointerT; held: number } | null = null; // and for how many seconds

	// moves: whether holding it may move the camera now.
	press(p: PointerT, moves: boolean) {
		this.touches.add(p.pointerId);
		this.finger = moves && this.touches.size === 1 ? { at: p, held: 0 } : null;
	}

	moveTo(p: PointerT) {
		const f = this.finger;
		if (!f || f.at.pointerId !== p.pointerId || f.held >= HOLD) return;
		if (Math.hypot(p.clientX - f.at.clientX, p.clientY - f.at.clientY) > WANDER) this.drop();
	}

	release(p: PointerT) {
		this.touches.delete(p.pointerId);
		if (this.finger?.at.pointerId === p.pointerId) this.drop();
	}

	// It moves nothing until it's lifted and pressed again.
	drop() {
		this.finger = null;
	}

	// dt seconds on: the metres to go forward (0: not held for long enough), faster the longer it's
	// held. away: metres to what the camera turns about, so the speed suits close up and far off.
	step(dt: number, away: number) {
		if (!this.finger) return 0;
		this.finger.held += dt;
		if (this.finger.held < HOLD) return 0;
		return Math.max(0.5, away * 0.4) * Math.min(3, this.finger.held) * Math.min(dt, MAX_STEP);
	}
}
