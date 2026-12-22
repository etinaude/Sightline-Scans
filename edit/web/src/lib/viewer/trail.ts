// The scanner's path. While the scan plays it's drawn as far as the scanner had got, with a dot
// where it was. Its own class, with a scene of its own, because it's drawn over the finished map:
// the eye-dome lighting would shade it.
import * as THREE from 'three';
import { LineMaterial } from 'three/addons/lines/LineMaterial.js';
import { LineSegments2 } from 'three/addons/lines/LineSegments2.js';
import { LineSegmentsGeometry } from 'three/addons/lines/LineSegmentsGeometry.js';
import type { Vec3T, ViewCameraT } from './coords';
import { segmentsTo, type SegmentsT } from './route';

const COLOUR = 0xb8fff2; // a light accent (the README animation's)
const WIDTH = 2.5; // CSS px where it's in sight; behind walls, thinner and faint
const DOT_SIZE = 14; // CSS px

// A white dot ringed dark, then light, so it shows on any colour.
const DOT_VERTEX = `
uniform float uSize;
void main() {
  gl_PointSize = uSize;
  gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
}`;
const DOT_FRAGMENT = `
void main() {
  float r = length(gl_PointCoord * 2.0 - 1.0);
  if (r > 1.0) discard;
  vec3 c = r < 0.5 ? vec3(1.0) : r < 0.72 ? vec3(0.05, 0.06, 0.08) : vec3(0.72, 1.0, 0.95);
  gl_FragColor = vec4(c, r < 0.72 ? 1.0 : 0.85);
}`;

export class Trail {
	shown = false;
	private readonly scene = new THREE.Scene();
	private readonly lines = [
		makeLine({ linewidth: WIDTH * 0.6, transparent: true, opacity: 0.35, depthTest: false }),
		makeLine({ linewidth: WIDTH })
	];
	private readonly dot = makeDot();
	private ends = new Uint32Array(); // the row each piece ends at (route.ts); none without a path
	private playing = false;

	constructor() {
		this.scene.add(...this.lines, this.dot);
		this.dot.renderOrder = 1; // over the lines
	}

	set(segments: SegmentsT | null) {
		const geometry = new LineSegmentsGeometry();
		if (segments) geometry.setPositions(segments.positions);
		this.lines[0].geometry.dispose(); // both lines'
		for (const line of this.lines) line.geometry = geometry;
		this.ends = segments?.ends ?? new Uint32Array();
		this.progress(null);
	}

	// As far as `row`, with the scanner at `point`; null: all of the path, and no scanner.
	progress(at: { row: number; point: Vec3T } | null) {
		this.lines[0].geometry.instanceCount = at ? segmentsTo(this.ends, at.row) : Infinity;
		this.playing = at !== null;
		if (at) this.dot.position.set(...at.point);
	}

	// The map's own rotation, which the path has too.
	turn(rotation: THREE.Quaternion) {
		this.scene.quaternion.copy(rotation);
	}

	// riding: the camera is at the scanner, so no dot.
	render(renderer: THREE.WebGLRenderer, camera: ViewCameraT, riding: boolean) {
		if (!this.shown || !this.ends.length) return;
		this.dot.visible = this.playing && !riding;
		this.dot.material.uniforms.uSize.value = DOT_SIZE * renderer.getPixelRatio();
		renderer.autoClear = false;
		renderer.render(this.scene, camera);
		renderer.autoClear = true;
	}

	dispose() {
		this.lines[0].geometry.dispose();
		for (const line of this.lines) line.material.dispose();
		this.dot.geometry.dispose();
		this.dot.material.dispose();
	}
}

function makeLine(look: Partial<LineMaterial>) {
	const material = new LineMaterial({ color: COLOUR, depthWrite: false, ...look });
	const line = new LineSegments2(new LineSegmentsGeometry(), material);
	line.frustumCulled = false;
	return line;
}

function makeDot() {
	const geometry = new THREE.BufferGeometry();
	geometry.setAttribute('position', new THREE.BufferAttribute(new Float32Array(3), 3));
	const material = new THREE.ShaderMaterial({
		uniforms: { uSize: { value: 0 } },
		vertexShader: DOT_VERTEX,
		fragmentShader: DOT_FRAGMENT,
		transparent: true,
		depthTest: false,
		depthWrite: false
	});
	const dot = new THREE.Points(geometry, material);
	dot.frustumCulled = false;
	return dot;
}
