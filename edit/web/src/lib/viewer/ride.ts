// Riding along with the scanner: the camera at it, looking the way it went, and turned from that by
// dragging. Its own class because it's all sums on angles and times, which can be tested without
// a view: the viewer tells it where the scanner is, and has it move the camera each frame.
import * as THREE from 'three';

const { clamp } = THREE.MathUtils;

const EASE = 0.1; // seconds the camera takes to catch up with the scanner...
const TURN = 0.4; // ...and to turn the way it went
const JUMP = 2; // metres: further than this (a click on the timeline) it goes at once
const CLIMB = 0.5; // how much of a slope it tips up or down with
const MAX_PITCH = 1.4; // radians up or down
const LOOK_PER_PX = 0.004; // radians the view turns per CSS px dragged
const LOOK_HOLD = 1.5; // seconds a dragged view stays turned while playing...
const LOOK_BACK = 0.35; // ...before easing back ahead
const PLAYING = 0.2; // the scanner moved this many seconds ago or less: it's playing

// A finger or the mouse, as its events tell of it.
export type PointerT = Pick<PointerEvent, 'pointerId' | 'clientX' | 'clientY'>;

// Angles in radians: yaw about the vertical (0 along +z), pitch up from level.
export class Ride {
	private readonly pos = new THREE.Vector3(); // the camera, catching up with the scanner
	private scanner: THREE.Vector3 | null = null;
	private yaw: number;
	private pitch: number;
	private wantYaw: number;
	private wantPitch: number;
	private lookYaw = 0; // turned by dragging
	private lookPitch = 0;
	private drag: PointerT | null = null; // where the one dragging was last
	private held = 0; // seconds until a dragged view eases back
	private still = Infinity; // seconds since the scanner moved

	// dir: the way the camera looks now, kept until the scanner has gone somewhere.
	constructor(dir: THREE.Vector3) {
		this.yaw = this.wantYaw = Math.atan2(dir.x, dir.z);
		this.pitch = this.wantPitch = Math.asin(clamp(dir.y, -1, 1));
	}

	// The scanner is at `point`, going the way of `heading` (null: as it was going).
	follow(point: THREE.Vector3, heading: THREE.Vector3 | null) {
		if (heading) {
			const level = Math.hypot(heading.x, heading.z);
			// Straight up or down there's no telling which way it faced: as it was.
			if (level > 1e-3) this.wantYaw = Math.atan2(heading.x, heading.z);
			this.wantPitch = Math.atan2(heading.y * CLIMB, level);
		}
		if (!this.scanner || this.pos.distanceTo(point) > JUMP) {
			this.pos.copy(point);
			this.yaw = this.wantYaw;
			this.pitch = this.wantPitch;
		}
		if (this.scanner && !this.scanner.equals(point)) this.still = 0;
		this.scanner = point;
	}

	// Dragging turns the view, as if pulling the picture round. Of two fingers the last one put down
	// does: with both, the view would jump between them.
	press(p: PointerT) {
		this.drag = p;
	}

	dragTo(p: PointerT) {
		if (this.drag?.pointerId !== p.pointerId) return;
		this.lookYaw += (p.clientX - this.drag.clientX) * LOOK_PER_PX;
		this.lookPitch += (p.clientY - this.drag.clientY) * LOOK_PER_PX;
		// No further than straight up or down, so a drag back turns it at once.
		this.lookPitch = clamp(this.lookPitch, -MAX_PITCH - this.pitch, MAX_PITCH - this.pitch);
		this.drag = p;
	}

	release(p: PointerT) {
		if (this.drag?.pointerId !== p.pointerId) return;
		this.drag = null;
		this.held = LOOK_HOLD;
	}

	// dt seconds on: the camera eased after the scanner and the way it went, and, a moment after a
	// drag while it plays, back from where the drag turned it. Whether that moved the camera.
	move(camera: THREE.Camera, dt: number) {
		if (!this.scanner) return false;
		const ease = (seconds: number) => 1 - Math.exp(-dt / seconds);
		this.pos.lerp(this.scanner, ease(EASE));
		this.yaw += wrapAngle(this.wantYaw - this.yaw) * ease(TURN);
		this.pitch += (this.wantPitch - this.pitch) * ease(TURN);
		if (!this.drag && (this.held -= dt) <= 0 && this.still < PLAYING) {
			const left = 1 - ease(LOOK_BACK);
			this.lookYaw = wrapAngle(this.lookYaw) * left;
			this.lookPitch *= left;
		}
		this.still += dt;

		const pitch = clamp(this.pitch + this.lookPitch, -MAX_PITCH, MAX_PITCH);
		const dir = new THREE.Vector3();
		dir.setFromSphericalCoords(1, Math.PI / 2 - pitch, this.yaw + this.lookYaw);
		const was = { pos: camera.position.clone(), turn: camera.quaternion.clone() };
		camera.position.copy(this.pos);
		camera.lookAt(dir.add(this.pos));
		return was.pos.distanceTo(camera.position) > 1e-5 || was.turn.angleTo(camera.quaternion) > 1e-5;
	}
}

// An angle as the same turn between -pi and pi.
function wrapAngle(a: number) {
	return a - 2 * Math.PI * Math.round(a / (2 * Math.PI));
}
