// What's drawn under the cursor. Its own class for the materials, the target and the two ways of
// looking that the drawing itself has no use for.
import * as THREE from 'three';
import type { ViewCameraT } from './coords';
import type { PointsT, WallsT } from './points';
import { pickPointsMaterial, pickWallsMaterial, type SharedT } from './shaders';

// Where, as the scene has it, and which point (null on the walls).
type HitT = { world: THREE.Vector3; index: number | null };

const SIZE = 15; // device pixels across, around the cursor, searched for a point
const MIDDLE = (SIZE - 1) / 2;

export class Picker {
	private readonly pickPoints: THREE.ShaderMaterial;
	private readonly pickWalls: THREE.ShaderMaterial;
	private readonly target: THREE.WebGLRenderTarget | null; // null: this GPU can't draw floats
	private readonly pixels = new Float32Array(SIZE * SIZE * 4);
	private readonly raycaster = new THREE.Raycaster();

	// planes: the cuts, which hide what's behind them from the cursor too.
	constructor(
		private readonly renderer: THREE.WebGLRenderer,
		private readonly scene: THREE.Scene,
		private readonly u: SharedT,
		private readonly planes: THREE.Plane[]
	) {
		this.pickPoints = pickPointsMaterial(u, planes);
		this.pickWalls = pickWallsMaterial(planes);
		this.target = renderer.extensions.has('EXT_color_buffer_float')
			? new THREE.WebGLRenderTarget(SIZE, SIZE, {
					type: THREE.FloatType,
					minFilter: THREE.NearestFilter,
					magFilter: THREE.NearestFilter
				})
			: null;
	}

	// The point or wall nearest (x, y), CSS px in the canvas, of those the camera shows there.
	pick(
		x: number,
		y: number,
		camera: ViewCameraT,
		points: PointsT,
		walls: WallsT | null
	): HitT | null {
		return this.target
			? this.readBack(this.target, x, y, camera, points, walls)
			: this.castRay(x, y, camera, points, walls);
	}

	dispose() {
		this.target?.dispose();
		this.pickPoints.dispose();
		this.pickWalls.dispose();
	}

	// Draw the pixels around the cursor with every point writing its position and index, then read
	// them back: exact, and a few ms even for millions of points.
	private readBack(
		target: THREE.WebGLRenderTarget,
		x: number,
		y: number,
		camera: ViewCameraT,
		points: PointsT,
		walls: WallsT | null
	): HitT | null {
		const { renderer, scene } = this;
		const { x: width, y: height } = renderer.getSize(new THREE.Vector2());
		const px = 1 / renderer.getPixelRatio(); // a device pixel, in CSS px
		const view = camera.view && { ...camera.view };
		const { background } = scene;
		const pointsMaterial = points.material;
		const wallsMaterial = walls?.material;
		const alpha = renderer.getClearAlpha();

		camera.setViewOffset(
			width,
			height,
			(view?.enabled ? view.offsetX : 0) + x - MIDDLE * px,
			y - MIDDLE * px,
			SIZE * px,
			SIZE * px
		);
		scene.background = null;
		points.material = this.pickPoints;
		if (walls) walls.material = this.pickWalls;
		renderer.setClearAlpha(0);
		renderer.setRenderTarget(target);
		renderer.render(scene, camera);

		renderer.setRenderTarget(null);
		renderer.setClearAlpha(alpha);
		if (walls && wallsMaterial) walls.material = wallsMaterial;
		points.material = pointsMaterial;
		scene.background = background;
		camera.view = view;
		camera.updateProjectionMatrix();

		const { pixels } = this;
		renderer.readRenderTargetPixels(target, 0, 0, SIZE, SIZE, pixels);
		return nearest(pixels);
	}

	// Test every point on the CPU: slow with millions of them.
	private castRay(
		x: number,
		y: number,
		camera: ViewCameraT,
		points: PointsT,
		walls: WallsT | null
	): HitT | null {
		const { x: width, y: height } = this.renderer.getSize(new THREE.Vector2());
		const ndc = new THREE.Vector2((x / width) * 2 - 1, -(y / height) * 2 + 1);
		this.raycaster.setFromCamera(ndc, camera);
		this.raycaster.params.Points.threshold = Math.max(this.u.uSize.value, 0.02);
		// As the shaders' filteredOut.
		const intensity = points.geometry.getAttribute('intensity');
		const [low, high] = this.u.uKeep.value.toArray();
		const kept = (i: number) => intensity.getX(i) >= low && intensity.getX(i) <= high;
		const targets = [points, ...(walls ? [walls] : [])].filter((o) => o.visible);
		const hit = this.raycaster
			.intersectObjects<PointsT | WallsT>(targets, false)
			.find(
				(h) =>
					this.planes.every((p) => p.distanceToPoint(h.point) >= 0) &&
					(h.object !== points || kept(h.index!))
			);
		return hit ? { world: hit.point, index: hit.object === points ? hit.index! : null } : null;
	}
}

// Of the pixels drawn on (shaders.ts: x, y, z and the point's index + 1, or -1 for the walls), the
// one nearest the middle.
function nearest(pixels: Float32Array): HitT | null {
	let best = -1;
	let bestD = Infinity;
	for (let j = 0; j < SIZE; j++) {
		for (let i = 0; i < SIZE; i++) {
			const k = (j * SIZE + i) * 4;
			if (pixels[k + 3] === 0) continue;
			const d = (i - MIDDLE) ** 2 + (j - MIDDLE) ** 2;
			if (d < bestD) {
				bestD = d;
				best = k;
			}
		}
	}
	if (best < 0) return null;
	const [x, y, z, id] = pixels.subarray(best, best + 4);
	return { world: new THREE.Vector3(x, y, z), index: id > 0 ? Math.round(id) - 1 : null };
}
