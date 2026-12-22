// What's under the cursor on a GPU that can't draw floats: worked out here, so it needs no WebGL.
import { expect, test } from 'bun:test';
import * as THREE from 'three';
import type { ViewHeaderT } from '#lib/types/types.ts';
import { Picker } from './pick';
import { MapPoints } from './points';
import { sharedUniforms } from './shaders';

// Three points one behind the other along -z, from a camera at the origin: dim, bright, dim.
const pos = [0, 0, -1, 0, 0, -2, 0, 0, -3];
const shades = [10, 200, 10];

function setUp() {
	const buf = new ArrayBuffer(3 * 14);
	new Float32Array(buf, 0, 9).set(pos);
	new Uint8Array(buf, 3 * 12, 3).set(shades);
	const u = sharedUniforms();
	const planes: THREE.Plane[] = [];
	const points = new MapPoints({ shown: 3 } as ViewHeaderT, buf, u, planes).object;
	const renderer = {
		extensions: { has: () => false },
		getSize: (v: THREE.Vector2) => v.set(200, 100)
	} as unknown as THREE.WebGLRenderer;
	const camera = new THREE.PerspectiveCamera(60, 2, 0.01, 100);
	const picker = new Picker(renderer, new THREE.Scene(), u, planes);
	const at = (x: number, y: number) => picker.pick(x, y, camera, points, null);
	return { u, planes, points, at };
}

test('picks the nearest point under the cursor, and nothing beside it', () => {
	const { at } = setUp();
	expect(at(100, 50)?.index).toBe(0);
	expect(at(100, 50)?.world.z).toBeCloseTo(-1);
	expect(at(20, 50)).toBeNull();
});

test('leaves out what the cuts, the intensity filter and playing hide', () => {
	const { u, planes, points, at } = setUp();
	u.uKeep.value.set(0.5, 1);
	expect(at(100, 50)?.index).toBe(1);
	u.uKeep.value.set(0, 1);
	planes.push(new THREE.Plane(new THREE.Vector3(0, 0, -1), -2.5)); // only z below -2.5
	expect(at(100, 50)?.index).toBe(2);
	points.geometry.setDrawRange(0, 2);
	expect(at(100, 50)).toBeNull();
	planes.length = 0;
	points.visible = false;
	expect(at(100, 50)).toBeNull();
});
