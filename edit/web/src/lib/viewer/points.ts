// What a map is made of, as the GPU has it: its points and, once made, its walls. Where they are
// is relative to the view's centre, in the map's own axes.
import * as THREE from 'three';
import type { MeshHeaderT, ViewHeaderT } from '#lib/types/types.ts';
import { readMesh, readView } from './bins';
import { NO_FIT, pointsMaterial, wallsMaterial, type SharedT } from './shaders';

export type PointsT = THREE.Points<THREE.BufferGeometry, THREE.ShaderMaterial>;
export type WallsT = THREE.Mesh<THREE.BufferGeometry, THREE.Material>;

const FRESH = 0.03; // playing the scan: the share of its points shown brighter, as just recorded
const HEIGHTS_OF = 200000; // points at most that the range of heights is worked out from

// The points, which of them are marked, and how many are shown while the scan plays. Its own class
// so that what the shaders are told of them (u) is set beside the arrays it's about.
export class MapPoints {
	readonly object: PointsT;
	readonly data: ReturnType<typeof readView>;
	shown: number | null = null; // how many are, while the scan plays; null: all of them

	constructor(
		header: ViewHeaderT,
		buf: ArrayBuffer,
		private readonly u: SharedT,
		planes: THREE.Plane[]
	) {
		this.data = readView(header, buf);
		const { pos, intensity, source, fit } = this.data;
		const geometry = new THREE.BufferGeometry();
		geometry.setAttribute('position', new THREE.BufferAttribute(pos, 3));
		geometry.setAttribute('intensity', new THREE.BufferAttribute(intensity, 1, true));
		geometry.setAttribute('source', new THREE.BufferAttribute(source, 1));
		if (fit) geometry.setAttribute('fit', new THREE.BufferAttribute(fit, 1, true));
		geometry.computeBoundingSphere();
		this.object = new THREE.Points(geometry, pointsMaterial(u, planes));
		this.reveal(null);
		this.mark(null);
	}

	get count() {
		return this.data.intensity.length;
	}

	// Heights along `up`: the lowest, the 2nd and 98th percentiles, and the highest.
	heights(up: THREE.Vector3) {
		const { pos } = this.data;
		const step = Math.max(1, Math.floor(this.count / HEIGHTS_OF));
		const hs: number[] = [];
		for (let i = 0; i < this.count; i += step) {
			hs.push(pos[i * 3] * up.x + pos[i * 3 + 1] * up.y + pos[i * 3 + 2] * up.z);
		}
		hs.sort((a, b) => a - b);
		return {
			lowest: hs[0] ?? 0,
			low: hs[Math.floor(hs.length * 0.02)] ?? 0,
			high: hs[Math.floor(hs.length * 0.98)] ?? 1,
			highest: hs[hs.length - 1] ?? 1
		};
	}

	// Those about to be deleted, drawn red: a 1 for each, in order; null for none.
	mark(marks: Uint8Array | null) {
		const { geometry } = this.object;
		const now = geometry.getAttribute('marked');
		if (!marks) geometry.deleteAttribute('marked');
		else if (now?.array === marks) now.needsUpdate = true;
		else geometry.setAttribute('marked', new THREE.BufferAttribute(marks, 1));
		this.u.uMarking.value = marks !== null;
	}

	// Only the first `count`, which are in the order they were recorded (SLAM saves them so, and
	// every step since keeps it), the newest of them brighter; null: all of them.
	reveal(count: number | null) {
		const n = this.count;
		const shown = count === null ? n : Math.round(THREE.MathUtils.clamp(count, 0, n));
		this.object.geometry.setDrawRange(0, count === null ? Infinity : shown);
		this.shown = count === null ? null : shown;
		this.u.uReveal.value = shown;
		this.u.uFresh.value = count === null || shown >= n ? 0 : Math.max(1, n * FRESH);
	}

	// Intensity (0-1), scan and fit byte of point i, for the readout.
	info(i: number) {
		const { intensity, source, fit } = this.data;
		if (i < 0 || i >= this.count) return null;
		return { intensity: intensity[i] / 255, source: source[i], fit: fit ? fit[i] : null };
	}
}

export function makeWalls(
	header: MeshHeaderT,
	buf: ArrayBuffer,
	u: SharedT,
	planes: THREE.Plane[]
): WallsT {
	const { pos, index, intensity, source } = readMesh(header, buf);
	const geometry = new THREE.BufferGeometry();
	geometry.setAttribute('position', new THREE.BufferAttribute(pos, 3));
	geometry.setIndex(new THREE.BufferAttribute(index, 1));
	geometry.setAttribute('intensity', new THREE.BufferAttribute(intensity, 1, true));
	geometry.setAttribute('source', new THREE.BufferAttribute(source, 1));
	// The walls weren't compared between scans: grey when colouring by fit.
	const fit = new Uint8Array(header.vertices).fill(NO_FIT);
	geometry.setAttribute('fit', new THREE.BufferAttribute(fit, 1, true));
	geometry.computeVertexNormals();
	geometry.computeBoundingSphere();
	return new THREE.Mesh(geometry, wallsMaterial(u, planes));
}

export function disposeObject(object: PointsT | WallsT) {
	object.removeFromParent();
	object.geometry.dispose();
	object.material.dispose();
}
