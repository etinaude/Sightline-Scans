// Where things are. The map frame is the files' own: the first scan's start, with z up as
// FAST-LIO recorded it, which isn't level. The view (three.js world) is y-up, centred on the map,
// and levelled once "up" is known. Measurements and markers are kept in map coordinates, so they
// survive trims, levelling and reloads.
import * as THREE from 'three';

export type Vec3T = [number, number, number];

// 3D's camera, and plan's and elevation's.
export type ViewCameraT = THREE.PerspectiveCamera | THREE.OrthographicCamera;

// Where "up" came from: three floor points picked in the viewer, or a saved scan levelled so.
export type LevelT = { up: Vec3T; from: 'points' | 'saved' };

// z-up maps in the y-up view: (x, y, z) -> (x, z, -y).
const Z_UP = new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(1, 0, 0), -Math.PI / 2);
const Z = new THREE.Vector3(0, 0, 1);

export const vec = (p: Vec3T) => new THREE.Vector3(p[0], p[1], p[2]);
const arr = (v: THREE.Vector3): Vec3T => [v.x, v.y, v.z];

// The smallest rotation taking `up` to +z: it keeps the map's heading as near as it can.
function levelRotation(up: Vec3T | null) {
	const q = new THREE.Quaternion();
	if (up) q.setFromUnitVectors(vec(up).normalize(), Z);
	return q;
}

export class Frame {
	readonly centre: THREE.Vector3; // map coordinates of the view's origin
	readonly up: THREE.Vector3; // the real up, in map coordinates (+z until levelled)
	readonly level: THREE.Quaternion; // map -> levelled, about the map's origin (the start)
	readonly rotation: THREE.Quaternion; // map -> view: levelled, then z-up to y-up
	readonly levelled: boolean;
	readonly #toWorld = new THREE.Matrix4();
	readonly #toMap = new THREE.Matrix4();
	readonly #back: THREE.Quaternion; // view -> map

	constructor(centre: Vec3T, up: Vec3T | null = null) {
		this.centre = vec(centre);
		this.levelled = up !== null;
		this.up = up ? vec(up).normalize() : Z.clone();
		this.level = levelRotation(up);
		this.rotation = Z_UP.clone().multiply(this.level);
		this.#back = this.rotation.clone().invert();
		// world = rotation * (p - centre)
		const c = this.centre;
		this.#toWorld
			.makeRotationFromQuaternion(this.rotation)
			.multiply(new THREE.Matrix4().makeTranslation(-c.x, -c.y, -c.z));
		this.#toMap.copy(this.#toWorld).invert();
	}

	toWorld(p: Vec3T) {
		return vec(p).applyMatrix4(this.#toWorld);
	}

	toMap(v: THREE.Vector3): Vec3T {
		return arr(v.clone().applyMatrix4(this.#toMap));
	}

	// A direction, which only turns.
	dirToWorld(d: Vec3T) {
		return vec(d).applyQuaternion(this.rotation);
	}

	dirToMap(v: THREE.Vector3): Vec3T {
		return arr(v.clone().applyQuaternion(this.#back));
	}

	// Levelled coordinates: turned about the map's origin, where the first scan started.
	levelledOf(p: Vec3T): Vec3T {
		return arr(vec(p).applyQuaternion(this.level));
	}

	// Height above the start, along up (map z until levelled).
	height(p: Vec3T) {
		return vec(p).dot(this.up);
	}

	// World y is height less the centre's height.
	get centreHeight() {
		return this.centre.dot(this.up);
	}
}

// The straight distance between two map points, and when levelled its level and vertical parts.
export function split(a: Vec3T, b: Vec3T, frame: Frame) {
	const d = vec(b).sub(vec(a));
	const length = d.length();
	if (!frame.levelled) return { length, level: null, vertical: null };
	const vertical = d.dot(frame.up);
	return { length, level: Math.sqrt(Math.max(0, length ** 2 - vertical ** 2)), vertical };
}

// Up from three points on level ground, or why they won't do. The answer points the same way as
// `current` (the up shown now), so a pick can't turn the map upside down.
export function upFromPoints(points: Vec3T[], current: Vec3T) {
	const [a, b, c] = points.map(vec);
	const sides = [a.distanceTo(b), b.distanceTo(c), c.distanceTo(a)];
	if (Math.min(...sides) < 0.1) {
		return { error: 'The points are too close together: pick them at least 10 cm apart.' };
	}
	const n = new THREE.Vector3().crossVectors(b.clone().sub(a), c.clone().sub(a));
	// Twice the triangle's area against its longest side squared: near 0 when nearly in a line.
	if (n.length() / Math.max(...sides) ** 2 < 0.05) {
		return { error: 'The points are nearly in a line: pick a triangle on the floor.' };
	}
	n.normalize();
	const ref = vec(current).normalize();
	if (n.dot(ref) < 0) n.negate();
	const tilt = THREE.MathUtils.radToDeg(Math.acos(Math.min(1, n.dot(ref))));
	return { up: arr(n), tilt };
}

// v turned by `degrees` about axis (right-handed).
export function turn(v: Vec3T, axis: THREE.Vector3, degrees: number): Vec3T {
	return arr(vec(v).applyAxisAngle(axis.clone().normalize(), THREE.MathUtils.degToRad(degrees)));
}

export const formatLength = (m: number) => `${m.toFixed(2)} m`;
