// The 3D explorer: the merged points, those about to go marked red, and the walls. Orbit and fly; plan and
// elevation views; cuts; the point under the cursor; eye-dome lighting. Everything in the map is
// in one group turned by the map's Frame (levelling included), and colours are worked out on the
// GPU. The scanner's path is drawn over it all, after the eye-dome lighting. It draws only when
// something changed.
import * as THREE from 'three';
import { OrbitControls } from 'three/addons/controls/OrbitControls.js';
import { PointerLockControls } from 'three/addons/controls/PointerLockControls.js';
import { LineMaterial } from 'three/addons/lines/LineMaterial.js';
import { LineSegments2 } from 'three/addons/lines/LineSegments2.js';
import { LineSegmentsGeometry } from 'three/addons/lines/LineSegmentsGeometry.js';
import type { ColourModeT, MeshHeaderT, ShowT, ViewHeaderT } from '#lib/types/types.ts';
import { Frame, vec, type LevelT, type Vec3T } from './coords';
import { simplify, type OutlineT } from './area';
import { EDL_FRAGMENT, EDL_VERTEX } from './edl';
import { Gizmo } from './gizmo';
import { segmentsTo } from './route';
import {
	MAX_POINT,
	MODES,
	disposeShared,
	pickPointsMaterial,
	pickWallsMaterial,
	pointsMaterial,
	sharedUniforms,
	wallsMaterial
} from './shaders';

export type ProjectionT = '3d' | 'plan' | 'elevation';

// What's under the cursor: where (map coordinates) and which point (null on the walls).
export type PickT = { map: Vec3T; index: number | null };

// The camera in map coordinates, for links and reloads. height: metres shown top to bottom.
export type CameraT = { position: Vec3T; target: Vec3T; projection: ProjectionT; height: number };

// What's hidden: above or below a height (above the start, along up), and everything but a
// vertical slab (normal: horizontal, in map coordinates).
export type SectionT = { centre: Vec3T; normal: Vec3T; thickness: number };
export type CutsT = { above: number | null; below: number | null; section: SectionT | null };

type PointsT = THREE.Points<THREE.BufferGeometry, THREE.ShaderMaterial>;
type MeshT = THREE.Mesh<THREE.BufferGeometry, THREE.Material>;

export type ViewerEventsT = {
	onFly?: (flying: boolean) => void;
	onFollow?: (following: boolean) => void; // riding along the scanner's path
	onError?: (title: string, text: string) => void;
	onClick?: (hit: PickT | null) => void; // a click (not a drag) on the map
	onHover?: (hit: PickT | null) => void; // while setHover(true)
	onRender?: () => void; // after each frame: the overlay follows
	onRest?: () => void; // the camera stopped moving
};

export type ShowOptionsT = {
	keepView: boolean; // the same map after a clean-up or undo: the camera and height colours stay
	mode: ColourModeT;
	pointSize: number;
	level: LevelT | null;
};

// The point-size slider (0-100) runs from 4 mm to 50 cm on a log scale.
export const sliderToSize = (slider: number) => 0.004 * Math.pow(125, slider / 100);
export function defaultSlider(spacing: number | undefined) {
	const size = Math.min(0.5, Math.max(0.004, (spacing || 0.02) * 1.6));
	return Math.round((Math.log(size / 0.004) / Math.log(125)) * 100);
}

const PICK = 15; // device pixels around the cursor searched for a point
const LOOK = Math.tan(Math.PI / 6); // orthographic points drawn as big as perspective ones
const GO_NEAR = 6; // metres from a marker or spot the camera comes to
const GO_SECONDS = 0.35; // going there
// A press that moves further (CSS px) or lasts longer (ms) than these is a drag, not a click.
const CLICK_PX = 4;
const CLICK_MS = 400;
const HOLD_MS = 300; // a finger held still this long moves the camera forward (phones)
const HOLD_PX = 10; // how far it may wander before it's a drag that turns the view instead
const START = new THREE.Vector3(0.55, 0.6, 0.6).normalize(); // the reset view's direction
const FRESH = 0.03; // playing the scan: the share of its points shown brighter, as just recorded
const TRAIL = 0xb8fff2; // the scanner's path: a light accent (the README animation's)
const TRAIL_WIDTH = 2.5; // CSS px where it's in sight; behind walls, thinner and faint
const RIG_SIZE = 14; // CSS px: the scanner, while playing
const FOV = 60; // degrees, top to bottom
// Riding along the scanner's path: the camera at the scanner, looking the way it went.
const RIDE_FOV = 75; // wider, as from inside
const RIDE_POINT = 5; // CSS px at most: points beside the camera would fill the view
const RIDE_EASE = 0.1; // seconds the camera takes to catch up with the scanner...
const RIDE_TURN = 0.4; // ...and to turn the way it went
const RIDE_JUMP = 2; // metres: further than this (a click on the timeline) it goes at once
const RIDE_CLIMB = 0.5; // how much of a slope it tips up or down with
const MAX_PITCH = 1.4; // radians up or down
const LOOK_PER_PX = 0.004; // radians the view turns per CSS px dragged
const LOOK_HOLD = 1.5; // seconds a dragged view stays turned while playing...
const LOOK_BACK = 0.35; // ...before easing back ahead
const MOVING_MS = 200; // the scanner moved this recently: it's playing

// The scanner while playing: a white dot ringed dark, then light, so it shows on any colour.
const RIG_VERTEX = `
uniform float uSize;
void main() {
  gl_PointSize = uSize;
  gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
}`;
const RIG_FRAGMENT = `
void main() {
  float r = length(gl_PointCoord * 2.0 - 1.0);
  if (r > 1.0) discard;
  vec3 c = r < 0.5 ? vec3(1.0) : r < 0.72 ? vec3(0.05, 0.06, 0.08) : vec3(0.72, 1.0, 0.95);
  gl_FragColor = vec4(c, r < 0.72 ? 1.0 : 0.85);
}`;

// Riding along: angles about the vertical (yaw, 0 along +z) and up from level (pitch).
type RideT = {
	pos: THREE.Vector3; // the camera, catching up with the scanner (world)
	want: THREE.Vector3 | null; // the scanner
	yaw: number;
	pitch: number;
	wantYaw: number;
	wantPitch: number;
	lookYaw: number; // turned by dragging
	lookPitch: number;
	drag: { x: number; y: number } | null;
	held: number; // seconds until a dragged view eases back
	movedAt: number; // when the scanner last moved (ms)
	back: { projection: ProjectionT; target: THREE.Vector3; dir: THREE.Vector3; height: number };
};

type RouteLineT = {
	geometry: LineSegmentsGeometry;
	ends: Uint32Array; // the row each piece ends at (route.ts)
	lines: LineSegments2[]; // the faint one behind walls, then the one in sight
	rig: THREE.Points<THREE.BufferGeometry, THREE.ShaderMaterial>;
};

export class Viewer {
	heights: [number, number] = [0, 1]; // what the colour ramp spans, above the start
	extent: [number, number] = [0, 1]; // the lowest and highest point, above the start
	flying = false;
	projection: ProjectionT = '3d';
	frame: Frame | null = null;
	toolActive = false; // a tool takes the clicks: double-click doesn't recentre then

	private readonly renderer: THREE.WebGLRenderer;
	private readonly scene = new THREE.Scene();
	private readonly map = new THREE.Group(); // points and walls, in map coordinates
	private readonly overlay = new THREE.Scene(); // drawn over the map: the scanner's path
	private readonly overlayMap = new THREE.Group(); // turned with `map`
	private readonly persp = new THREE.PerspectiveCamera(FOV, 1, 0.03, 1000);
	private readonly ortho = new THREE.OrthographicCamera(-1, 1, 1, -1, 0.01, 1000);
	private camera: THREE.PerspectiveCamera | THREE.OrthographicCamera = this.persp;
	private orthoHeight = 10;
	private readonly orbit: OrbitControls;
	private readonly fly: PointerLockControls;
	private readonly timer = new THREE.Timer();
	private readonly raycaster = new THREE.Raycaster();
	private readonly u = sharedUniforms();
	private readonly planes: THREE.Plane[] = []; // the cuts, shared by every material
	private readonly pickPoints: THREE.ShaderMaterial;
	private readonly pickWalls: THREE.ShaderMaterial;
	private readonly pickTarget: THREE.WebGLRenderTarget | null; // null: no float targets
	private readonly pickBuffer = new Float32Array(PICK * PICK * 4);
	private readonly gizmo = new Gizmo();
	private readonly edlMaterial: THREE.ShaderMaterial;
	private readonly quadScene = new THREE.Scene();
	private readonly quadCamera = new THREE.OrthographicCamera(-1, 1, 1, -1, 0, 1);
	private readonly listeners: [EventTarget, string, EventListener, AddEventListenerOptions?][] = [];
	private rt: THREE.WebGLRenderTarget | null = null; // made by resize()
	private readonly size = new THREE.Vector2(); // drawing buffer
	private shift = 0; // CSS px the picture is moved by, to centre it beside the panel

	private points: PointsT | null = null;
	private data: { pos: Float32Array; intensity: Uint8Array; source: Uint8Array } | null = null;
	private mesh: MeshT | null = null; // the walls
	private route: RouteLineT | null = null; // the scanner's path
	private routeShown = false;
	private rigShown = false; // the scanner's dot, while playing
	private ride: RideT | null = null;
	private revealed: number | null = null; // playing the scan: how many points are shown

	private cuts: CutsT = { above: null, below: null, section: null };
	private showing: ShowT = 'walls'; // with walls made: points, walls or both
	private dirty = true;
	private moving = false;
	private radius = 10;
	private speed = 2;
	private leftInset = 0;
	private gizmoShown = true;
	private keys = new Set<string>();
	// Going to a point: the target, and the camera's offset from it, over a moment.
	private targetAnim: {
		from: THREE.Vector3;
		to: THREE.Vector3;
		offsetFrom: THREE.Vector3;
		offsetTo: THREE.Vector3;
		t: number;
	} | null = null;
	private down: { x: number; y: number; t: number } | null = null;
	private pointer: { x: number; y: number } | null = null;
	private holdToMove = false; // phones: a finger held still moves the camera forward
	private readonly touches = new Set<number>(); // fingers on the screen, by pointer id
	// A finger held down that may move the camera forward: since when, and whether it is yet.
	private hold: { id: number; x: number; y: number; t: number; going: boolean } | null = null;
	private hoverWanted = false;
	private hoverStale = false;

	constructor(
		private readonly canvas: HTMLCanvasElement,
		private readonly events: ViewerEventsT = {}
	) {
		THREE.ColorManagement.enabled = false; // colours are used exactly as computed
		this.renderer = new THREE.WebGLRenderer({
			canvas,
			antialias: false,
			powerPreference: 'high-performance'
		});
		this.renderer.outputColorSpace = THREE.LinearSRGBColorSpace;
		this.renderer.localClippingEnabled = true;
		this.renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2));
		this.scene.background = new THREE.Color(0x0d1014);
		this.scene.add(this.map);
		this.overlay.add(this.overlayMap);

		this.orbit = new OrbitControls(this.persp, canvas);
		this.orbit.enableDamping = true;
		this.orbit.dampingFactor = 0.15;
		this.orbit.screenSpacePanning = true;
		this.orbit.addEventListener('change', () => (this.dirty = true));

		this.fly = new PointerLockControls(this.persp, canvas);
		this.fly.addEventListener('change', () => (this.dirty = true));
		this.fly.addEventListener('lock', () => this.flyStarted());
		this.fly.addEventListener('unlock', () => this.flyStopped());

		// The walls are lit from above and by a lamp at the camera, so their shape shows.
		this.scene.add(new THREE.HemisphereLight(0xffffff, 0x3a3f47, 1.2));
		for (const camera of [this.persp, this.ortho]) {
			const headlight = new THREE.DirectionalLight(0xffffff, 1.6);
			headlight.position.set(0, 0, 0);
			headlight.target.position.set(0, 0, -1);
			camera.add(headlight, headlight.target);
			this.scene.add(camera);
		}
		this.ortho.visible = false; // and so its lamp is off

		this.pickPoints = pickPointsMaterial(this.u, this.planes);
		this.pickWalls = pickWallsMaterial(this.planes);
		this.pickTarget = this.renderer.extensions.has('EXT_color_buffer_float')
			? new THREE.WebGLRenderTarget(PICK, PICK, {
					type: THREE.FloatType,
					minFilter: THREE.NearestFilter,
					magFilter: THREE.NearestFilter
				})
			: null;

		this.edlMaterial = new THREE.ShaderMaterial({
			uniforms: {
				tColor: { value: null },
				tDepth: { value: null },
				uSize: { value: new THREE.Vector2(1, 1) },
				cameraNear: { value: this.persp.near },
				cameraFar: { value: this.persp.far },
				strength: { value: 1.0 },
				uOrtho: { value: 0 }
			},
			vertexShader: EDL_VERTEX,
			fragmentShader: EDL_FRAGMENT,
			// It passes the map's depth on, so the path drawn after it is hidden behind walls.
			depthTest: true,
			depthFunc: THREE.AlwaysDepth,
			depthWrite: true
		});
		this.quadScene.add(new THREE.Mesh(new THREE.PlaneGeometry(2, 2), this.edlMaterial));

		this.listen(window, 'resize', () => this.resize());
		this.listen(canvas, 'dblclick', (e) => this.centreOn(e as MouseEvent));
		this.listen(canvas, 'pointerdown', (e) => {
			const p = e as PointerEvent;
			if (p.button === 0 && !this.flying)
				this.down = { x: p.clientX, y: p.clientY, t: p.timeStamp };
			if (this.ride) {
				this.ride.drag = { x: p.clientX, y: p.clientY };
				canvas.setPointerCapture(p.pointerId);
			}
			if (p.pointerType === 'touch') this.touchDown(p);
		});
		this.listen(canvas, 'pointerup', (e) => {
			this.touchUp(e as PointerEvent);
			this.pointerUp(e as PointerEvent);
			this.lookedAround();
		});
		this.listen(canvas, 'pointercancel', (e) => {
			this.touchUp(e as PointerEvent);
			this.lookedAround();
		});
		this.listen(canvas, 'pointermove', (e) => {
			const p = e as PointerEvent;
			this.pointer = { x: p.clientX, y: p.clientY };
			this.hoverStale = true;
			this.lookAround(p);
			const h = this.hold;
			if (h && !h.going && h.id === p.pointerId)
				if (Math.hypot(p.clientX - h.x, p.clientY - h.y) > HOLD_PX) this.hold = null;
		});
		this.listen(canvas, 'pointerleave', () => {
			this.pointer = null;
			if (this.hoverWanted) this.events.onHover?.(null);
		});
		this.listen(
			canvas,
			'wheel',
			(e) => {
				const closer = (e as WheelEvent).deltaY < 0;
				if (this.ride) this.zoomRide(closer);
				else if (this.flying) this.speed *= closer ? 1.25 : 0.8;
				else return;
				e.preventDefault();
			},
			{ passive: false }
		);
		this.listen(window, 'keydown', (e) => {
			if (!this.flying) return;
			this.keys.add((e as KeyboardEvent).code);
			e.preventDefault(); // Space must not press the focused button, and so on
		});
		this.listen(window, 'keyup', (e) => this.keys.delete((e as KeyboardEvent).code));
		this.listen(window, 'blur', () => this.keys.clear());
		this.listen(document, 'pointerlockerror', () =>
			this.events.onError?.(
				"Couldn't start flying",
				'Click "Fly through" to start (the browser needs a click).'
			)
		);
		this.resize();
		this.renderer.setAnimationLoop((time) => this.tick(time));
	}

	private listen(
		target: EventTarget,
		type: string,
		fn: EventListener,
		options?: AddEventListenerOptions
	) {
		target.addEventListener(type, fn, options);
		this.listeners.push([target, type, fn, options]);
	}

	dispose() {
		this.renderer.setAnimationLoop(null);
		for (const [target, type, fn, options] of this.listeners) {
			target.removeEventListener(type, fn, options);
		}
		if (this.flying) this.fly.unlock();
		this.orbit.dispose();
		this.fly.dispose();
		this.clearMesh();
		this.setRoute(null);
		if (this.points) disposeObject(this.points);
		this.rt?.depthTexture?.dispose();
		this.rt?.dispose();
		this.pickTarget?.dispose();
		this.pickPoints.dispose();
		this.pickWalls.dispose();
		this.edlMaterial.dispose();
		this.gizmo.dispose();
		disposeShared(this.u);
		this.renderer.dispose();
		this.renderer.forceContextLoss(); // else each page visit keeps a GPU context until GC
	}

	// Pixels on the left covered by the panel: the picture is centred in the rest.
	setLeftInset(px: number) {
		this.leftInset = px;
		this.resize();
	}

	setGizmo(on: boolean) {
		this.gizmoShown = on;
		this.dirty = true;
	}

	resize() {
		const w = window.innerWidth;
		const h = window.innerHeight;
		this.renderer.setSize(w, h, false);
		const aspect = w / h;
		this.persp.aspect = aspect;
		const half = this.orthoHeight / 2;
		this.ortho.left = -half * aspect;
		this.ortho.right = half * aspect;
		this.ortho.top = half;
		this.ortho.bottom = -half;
		const panel = this.leftInset;
		this.shift = panel > 0 && w > panel * 2 ? -panel / 2 : 0;
		for (const camera of [this.persp, this.ortho]) this.offset(camera);
		for (const line of this.route?.lines ?? []) line.material.resolution.set(w, h);
		if (this.route)
			this.route.rig.material.uniforms.uSize.value = RIG_SIZE * this.renderer.getPixelRatio();
		this.renderer.getDrawingBufferSize(this.size);
		// A new target rather than setSize(): its depth texture would keep the old size.
		if (this.rt) {
			this.rt.depthTexture?.dispose();
			this.rt.dispose();
		}
		this.rt = new THREE.WebGLRenderTarget(this.size.x, this.size.y);
		this.rt.depthTexture = new THREE.DepthTexture(this.size.x, this.size.y);
		this.edlMaterial.uniforms.tColor.value = this.rt.texture;
		this.edlMaterial.uniforms.tDepth.value = this.rt.depthTexture;
		this.edlMaterial.uniforms.uSize.value.copy(this.size);
		this.dirty = true;
	}

	private offset(camera: THREE.PerspectiveCamera | THREE.OrthographicCamera) {
		const w = window.innerWidth;
		const h = window.innerHeight;
		if (this.shift) camera.setViewOffset(w, h, this.shift, 0, w, h);
		else camera.clearViewOffset();
		camera.updateProjectionMatrix();
	}

	show(header: ViewHeaderT, buf: ArrayBuffer, options: ShowOptionsT) {
		const n = header.shown;
		const pos = new Float32Array(buf, 0, n * 3);
		const intensity = new Uint8Array(buf, n * 12, n);
		const source = new Uint8Array(buf, n * 13, n);
		const keepView = options.keepView && this.points !== null;
		if (this.points) disposeObject(this.points);
		const geometry = new THREE.BufferGeometry();
		geometry.setAttribute('position', new THREE.BufferAttribute(pos, 3));
		geometry.setAttribute('intensity', new THREE.BufferAttribute(intensity, 1, true));
		geometry.setAttribute('source', new THREE.BufferAttribute(source, 1));
		if (header.fit) {
			geometry.setAttribute(
				'fit',
				new THREE.BufferAttribute(new Uint8Array(buf, n * 14, n), 1, true)
			);
		}
		geometry.computeBoundingSphere();
		this.points = new THREE.Points(geometry, pointsMaterial(this.u, this.planes));
		this.map.add(this.points);
		this.data = { pos, intensity, source };
		this.u.uFresh.value = 0; // every point, as a new map is shown
		this.u.uMarking.value = false;
		this.revealed = null;

		const ext = header.max.map((v, i) => v - header.min[i]);
		this.radius = Math.max(0.5, Math.hypot(...ext) / 2);
		this.persp.near = Math.min(0.03, this.radius / 100);
		this.persp.far = Math.max(100, this.radius * 20);
		this.persp.updateProjectionMatrix();
		this.speed = Math.min(20, Math.max(0.5, this.radius / 15));

		this.setFrame(new Frame(header.centre, options.level?.up ?? null), !keepView);
		this.setPointSize(options.pointSize);
		this.setMode(options.mode);
		if (!keepView) this.resetView();
		this.applyShow();
	}

	private setFrame(frame: Frame, fresh: boolean) {
		this.frame = frame;
		this.map.quaternion.copy(frame.rotation);
		this.map.updateMatrixWorld(true);
		this.overlayMap.quaternion.copy(frame.rotation);
		this.overlayMap.updateMatrixWorld(true);
		this.u.uUp.value.copy(frame.up);
		this.gizmo.setFrame(frame.rotation, frame.levelled);
		if (fresh) this.fitHeights();
		this.applyCuts();
	}

	// The colour ramp spans the 2nd to 98th percentile of height (from up to 200k points).
	private fitHeights() {
		if (!this.data || !this.frame) return;
		const { pos } = this.data;
		const n = pos.length / 3;
		const up = this.frame.up;
		const step = Math.max(1, Math.floor(n / 200000));
		const hs: number[] = [];
		for (let i = 0; i < n; i += step) {
			hs.push(pos[i * 3] * up.x + pos[i * 3 + 1] * up.y + pos[i * 3 + 2] * up.z);
		}
		hs.sort((a, b) => a - b);
		const lo = hs[Math.floor(hs.length * 0.02)] ?? 0;
		const hi = hs[Math.floor(hs.length * 0.98)] ?? 1;
		this.u.uRange.value.set(lo, hi);
		const ch = this.frame.centreHeight;
		this.heights = [lo + ch, hi + ch];
		this.extent = [(hs[0] ?? 0) + ch, (hs[hs.length - 1] ?? 1) + ch];
		this.dirty = true;
	}

	// Level the map (or not): it turns about the spot in the middle of the view.
	setLevel(level: LevelT | null) {
		if (!this.frame) return;
		this.stopFollowing(false);
		const target = this.frame.toMap(this.orbit.target);
		const height = this.visibleHeight();
		this.setFrame(new Frame(this.frame.centre.toArray() as Vec3T, level?.up ?? null), true);
		this.place('3d', this.frame.toWorld(target), START, height);
	}

	// The points about to be deleted, drawn red: a 1 for each, in order; null for none.
	setMarks(marks: Uint8Array | null) {
		if (!this.points) return;
		const geometry = this.points.geometry;
		const now = geometry.getAttribute('marked');
		if (!marks) geometry.deleteAttribute('marked');
		else if (now?.array === marks) now.needsUpdate = true;
		else geometry.setAttribute('marked', new THREE.BufferAttribute(marks, 1));
		this.u.uMarking.value = marks !== null;
		this.dirty = true;
	}

	// The points as they're drawn, for choosing some of them (area.ts).
	get shownPoints() {
		return this.data;
	}

	// Left-drags draw outlines instead of turning the view, which right-drags then do.
	setDrawing(on: boolean) {
		const { ROTATE, PAN, DOLLY } = THREE.MOUSE;
		this.orbit.mouseButtons = {
			LEFT: on ? null : ROTATE,
			MIDDLE: DOLLY,
			RIGHT: on ? ROTATE : PAN
		};
		this.orbit.touches.ONE = on ? null : THREE.TOUCH.ROTATE;
	}

	// A line drawn round part of the view (CSS px), or everything turned about without one, with
	// what's hidden now: what isn't shown is never chosen. null: too small to be meant.
	outline(op: OutlineT['op'], line: [number, number][] = []): OutlineT | null {
		if (!this.frame) return null;
		const back = this.frame.rotation.clone().invert();
		const seen = {
			planes: this.planes.map((p) => {
				const n = p.normal.clone().applyQuaternion(back);
				return [n.x, n.y, n.z, p.constant] as [number, number, number, number];
			}),
			shades: this.u.uKeep.value.toArray() as [number, number],
			shown: this.revealed
		};
		if (op === 'invert') return { op, ...seen };
		const corners = simplify(line, 1);
		if (corners.length < 3) return null;
		this.camera.updateMatrixWorld();
		const matrix = new THREE.Matrix4()
			.multiplyMatrices(this.camera.projectionMatrix, this.camera.matrixWorldInverse)
			.multiply(this.map.matrixWorld);
		const [w, h] = [window.innerWidth, window.innerHeight];
		const polygon = corners.map(([x, y]): [number, number] => [(2 * x) / w - 1, 1 - (2 * y) / h]);
		return { op, ...seen, matrix: matrix.toArray(), polygon };
	}

	setMesh(header: MeshHeaderT, buf: ArrayBuffer) {
		this.clearMesh();
		const v = header.vertices;
		const t = header.triangles;
		const geometry = new THREE.BufferGeometry();
		geometry.setAttribute(
			'position',
			new THREE.BufferAttribute(new Float32Array(buf, 0, v * 3), 3)
		);
		geometry.setIndex(new THREE.BufferAttribute(new Uint32Array(buf, v * 12, t * 3), 1));
		const at = v * 12 + t * 12;
		geometry.setAttribute(
			'intensity',
			new THREE.BufferAttribute(new Uint8Array(buf, at, v), 1, true)
		);
		geometry.setAttribute('source', new THREE.BufferAttribute(new Uint8Array(buf, at + v, v), 1));
		// The walls weren't compared between scans: grey when colouring by fit.
		geometry.setAttribute('fit', new THREE.BufferAttribute(new Uint8Array(v).fill(255), 1, true));
		geometry.computeVertexNormals();
		geometry.computeBoundingSphere();
		this.mesh = new THREE.Mesh(geometry, wallsMaterial(this.u, this.planes));
		this.map.add(this.mesh);
		this.applyShow();
	}

	clearMesh() {
		if (this.mesh) disposeObject(this.mesh);
		this.mesh = null;
		this.applyShow();
	}

	setShow(what: ShowT) {
		this.showing = what;
		this.applyShow();
	}

	private applyShow() {
		const what = this.mesh ? this.showing : 'points';
		if (this.points) this.points.visible = what !== 'walls';
		if (this.mesh) this.mesh.visible = what !== 'points';
		this.dirty = true;
	}

	// Playing the scan as it was made: only the first `count` of the points, which are in the
	// order they were recorded (SLAM saves them so, and every step since keeps it), the newest of
	// them brighter; null shows them all.
	setReveal(count: number | null) {
		if (!this.points) return;
		const n = this.points.geometry.getAttribute('position').count;
		const shown = count === null ? n : Math.round(Math.min(n, Math.max(0, count)));
		this.points.geometry.setDrawRange(0, count === null ? Infinity : shown);
		this.revealed = count === null ? null : shown;
		this.u.uReveal.value = shown;
		this.u.uFresh.value = count === null || shown >= n ? 0 : Math.max(1, n * FRESH);
		this.dirty = true;
	}

	get pointCount() {
		return this.points?.geometry.getAttribute('position').count ?? 0;
	}

	// The scanner's path (route.ts's pieces, relative to the view's centre), or null for none.
	setRoute(segments: { positions: Float32Array; ends: Uint32Array } | null) {
		if (this.route) {
			for (const line of this.route.lines) line.material.dispose();
			this.route.geometry.dispose();
			this.route.rig.geometry.dispose();
			this.route.rig.material.dispose();
			this.overlayMap.clear();
			this.route = null;
		}
		if (segments && segments.ends.length) {
			const geometry = new LineSegmentsGeometry();
			geometry.setPositions(segments.positions);
			const line = (behind: boolean) => {
				const material = new LineMaterial({
					color: TRAIL,
					linewidth: behind ? TRAIL_WIDTH * 0.6 : TRAIL_WIDTH,
					transparent: behind,
					opacity: behind ? 0.35 : 1,
					depthTest: !behind,
					depthWrite: false
				});
				material.resolution.set(window.innerWidth, window.innerHeight);
				const l = new LineSegments2(geometry, material);
				l.frustumCulled = false;
				l.renderOrder = behind ? 0 : 1;
				return l;
			};
			const rigGeometry = new THREE.BufferGeometry();
			rigGeometry.setAttribute('position', new THREE.BufferAttribute(new Float32Array(3), 3));
			const rig = new THREE.Points(
				rigGeometry,
				new THREE.ShaderMaterial({
					uniforms: { uSize: { value: RIG_SIZE * this.renderer.getPixelRatio() } },
					vertexShader: RIG_VERTEX,
					fragmentShader: RIG_FRAGMENT,
					transparent: true,
					depthTest: false,
					depthWrite: false
				})
			);
			rig.frustumCulled = false;
			rig.renderOrder = 2;
			rig.visible = false;
			this.route = { geometry, ends: segments.ends, lines: [line(true), line(false)], rig };
			this.overlayMap.add(...this.route.lines, rig);
		}
		this.dirty = true;
	}

	setRouteShown(on: boolean) {
		this.routeShown = on;
		this.dirty = true;
	}

	// While playing: the path drawn as far as `row`, and the scanner at `point` (relative to the
	// view's centre). null: all of the path, and no scanner.
	setRouteProgress(at: { row: number; point: [number, number, number] } | null) {
		if (!this.route) return;
		this.route.geometry.instanceCount = at ? segmentsTo(this.route.ends, at.row) : Infinity;
		this.rigShown = at !== null;
		if (at) {
			const p = this.route.rig.geometry.getAttribute('position') as THREE.BufferAttribute;
			p.setXYZ(0, ...at.point);
			p.needsUpdate = true;
		}
		this.dirty = true;
	}

	setPointSize(slider: number) {
		this.u.uSize.value = sliderToSize(slider);
		this.dirty = true;
	}

	setMode(mode: ColourModeT) {
		this.u.uMode.value = MODES[mode];
		this.dirty = true;
	}

	// Fit colours: metres at the top of the ramp.
	setFitMax(metres: number) {
		this.u.uFitMax.value = metres;
		this.dirty = true;
	}

	// Intensity (0-1), scan and fit byte of point i, for the readout.
	pointInfo(i: number) {
		const d = this.data;
		if (!d || i < 0 || i >= d.intensity.length) return null;
		const fit = this.points?.geometry.getAttribute('fit') as THREE.BufferAttribute | undefined;
		return {
			intensity: d.intensity[i] / 255,
			source: d.source[i],
			fit: fit ? (fit.array as Uint8Array)[i] : null
		};
	}

	// The intensities (0-1) shown; null ends keep everything that way.
	setIntensityCuts(below: number | null, above: number | null) {
		this.u.uKeep.value.set(below ?? 0, above ?? 1);
		this.dirty = true;
	}

	setCuts(cuts: CutsT) {
		this.cuts = cuts;
		this.applyCuts();
	}

	private applyCuts() {
		const f = this.frame;
		const c = this.cuts;
		this.planes.length = 0;
		if (f) {
			// World y is height less the centre's height.
			const y = (h: number) => h - f.centreHeight;
			if (c.above !== null)
				this.planes.push(new THREE.Plane(new THREE.Vector3(0, -1, 0), y(c.above)));
			if (c.below !== null)
				this.planes.push(new THREE.Plane(new THREE.Vector3(0, 1, 0), -y(c.below)));
			if (c.section) {
				const p = f.toWorld(c.section.centre);
				const n = vec(c.section.normal).applyQuaternion(f.rotation).normalize();
				const t = c.section.thickness / 2;
				this.planes.push(
					new THREE.Plane(n.clone(), t - n.dot(p)),
					new THREE.Plane(n.clone().negate(), t + n.dot(p))
				);
			}
		}
		this.dirty = true;
	}

	// A section through map point p, across the way the camera looks (level, so vertical).
	sectionAt(p: Vec3T, thickness: number): SectionT | null {
		if (!this.frame) return null;
		const dir = new THREE.Vector3();
		this.camera.getWorldDirection(dir);
		dir.y = 0;
		if (dir.lengthSq() < 0.04) {
			// Looking down: across the screen's up instead.
			dir.set(0, 1, 0).applyQuaternion(this.camera.quaternion).setY(0);
		}
		dir.normalize();
		const normal = dir.applyQuaternion(this.frame.rotation.clone().invert());
		return { centre: p, normal: [normal.x, normal.y, normal.z], thickness };
	}

	// Look at the section face on, in an orthographic elevation.
	faceSection(s: SectionT) {
		if (!this.frame) return;
		this.stopFollowing();
		const n = vec(s.normal).applyQuaternion(this.frame.rotation);
		const height = Math.max(4, Math.min(this.visibleHeight(), 30));
		this.place('elevation', this.frame.toWorld(s.centre), n.negate(), height);
	}

	setProjection(projection: ProjectionT) {
		this.stopFollowing();
		const target = this.orbit.target.clone();
		const dir = this.camera.position.clone().sub(target).normalize();
		if (projection === '3d' && Math.abs(dir.y) > 0.98) {
			// From the plan view: tip back to 50 degrees, looking the way the screen's up was.
			const ahead = new THREE.Vector3(0, 1, 0).applyQuaternion(this.camera.quaternion).setY(0);
			dir.copy(ahead.normalize().multiplyScalar(-Math.cos(0.87))).setY(Math.sin(0.87));
		}
		this.place(projection, target, dir, this.visibleHeight());
	}

	resetView() {
		this.stopFollowing();
		// Fitted to the narrower way of the view: across, on a portrait phone.
		const aspect = (window.innerWidth - this.leftInset) / window.innerHeight;
		const half = Math.atan(this.tanHalfFov() * Math.min(1, aspect));
		const d = (this.radius / Math.sin(half)) * 0.85;
		const height = 2 * d * this.tanHalfFov();
		this.place('3d', new THREE.Vector3(), START, height);
	}

	getCamera(): CameraT | null {
		if (!this.frame) return null;
		// Flying and riding along don't move the orbit's target: give the point ahead they'd orbit
		// once ended, and the height at which setCamera puts the camera back where it is.
		if (this.flying || this.ride) {
			const ahead = this.aheadDistance();
			return {
				position: this.frame.toMap(this.persp.position),
				target: this.frame.toMap(this.ahead()),
				projection: '3d',
				height: 2 * ahead * Math.tan(THREE.MathUtils.degToRad(FOV / 2))
			};
		}
		return {
			position: this.frame.toMap(this.camera.position),
			target: this.frame.toMap(this.orbit.target),
			projection: this.projection,
			height: this.visibleHeight()
		};
	}

	setCamera(c: CameraT) {
		if (!this.frame) return;
		this.stopFollowing();
		const target = this.frame.toWorld(c.target);
		const dir = this.frame.toWorld(c.position).sub(target);
		if (dir.lengthSq() < 1e-12) return;
		this.place(c.projection, target, dir, c.height);
	}

	// Look at target from direction dir, showing `height` metres top to bottom.
	private place(
		projection: ProjectionT,
		target: THREE.Vector3,
		dir: THREE.Vector3,
		height: number
	) {
		if (this.flying) {
			this.fly.unlock();
			// Now: the unlock event comes later, and orbiting ahead then would undo this.
			this.flyStopped();
		}
		this.targetAnim = null;
		this.hold = null;
		this.projection = projection;
		height = Math.max(0.2, height);
		const d = dir.clone().normalize();
		if (projection === '3d') {
			const dist = height / 2 / this.tanHalfFov();
			this.persp.position.copy(target).addScaledVector(d, dist);
			this.persp.up.set(0, 1, 0);
			this.use(this.persp, 0, Math.PI);
		} else {
			// Orthographic, from outside the map; turning only about the vertical.
			const phi = projection === 'plan' ? 1e-4 : Math.PI / 2;
			const away = this.radius * 3 + 1;
			const spherical = new THREE.Vector3().setFromSphericalCoords(away, phi, Math.atan2(d.x, d.z));
			this.ortho.position.copy(target).add(spherical);
			this.ortho.up.set(0, 1, 0);
			this.ortho.zoom = 1;
			this.ortho.near = 0.01;
			this.ortho.far = away * 2 + this.radius * 2;
			this.orthoHeight = height;
			this.use(this.ortho, phi, phi);
		}
		this.orbit.target.copy(target);
		this.camera.lookAt(target);
		this.orbit.update();
		this.resize();
	}

	private use(
		camera: THREE.PerspectiveCamera | THREE.OrthographicCamera,
		minPolar: number,
		maxPolar: number
	) {
		this.camera = camera;
		this.orbit.object = camera;
		this.orbit.minPolarAngle = minPolar;
		this.orbit.maxPolarAngle = maxPolar;
		this.persp.visible = camera === this.persp;
		this.ortho.visible = camera === this.ortho;
		this.u.uOrtho.value = camera === this.ortho ? 1 : 0;
	}

	// Metres from the top of the view to the bottom, at the orbit centre.
	private visibleHeight() {
		if (this.camera === this.ortho) return (this.ortho.top - this.ortho.bottom) / this.ortho.zoom;
		const d = this.persp.position.distanceTo(this.orbit.target);
		return 2 * d * this.tanHalfFov();
	}

	private tanHalfFov() {
		return Math.tan(THREE.MathUtils.degToRad(this.persp.fov / 2));
	}

	// Metres per CSS pixel: exact in plan and elevation, none in perspective (no single scale).
	metresPerPixel() {
		return this.camera === this.ortho ? this.visibleHeight() / window.innerHeight : null;
	}

	// Where map point p is on screen (CSS px in the canvas), or null behind the camera.
	project(p: Vec3T) {
		if (!this.frame) return null;
		const v = this.frame.toWorld(p).project(this.camera);
		if (v.z > 1 || v.z < -1) return null;
		return { x: ((v.x + 1) / 2) * window.innerWidth, y: ((1 - v.y) / 2) * window.innerHeight };
	}

	// Go to map point p: look at it, and in 3D come within GO_NEAR of it.
	lookAt(p: Vec3T) {
		if (!this.frame || this.flying) return;
		this.stopFollowing();
		const offset = this.orbit.object.position.clone().sub(this.orbit.target);
		const offsetTo = offset.clone();
		if (this.projection === '3d' && offset.length() > GO_NEAR) offsetTo.setLength(GO_NEAR);
		this.targetAnim = {
			from: this.orbit.target.clone(),
			to: this.frame.toWorld(p),
			offsetFrom: offset,
			offsetTo,
			t: 0
		};
	}

	private lookAlong(dir: THREE.Vector3) {
		this.stopFollowing();
		const height = this.visibleHeight();
		if (Math.abs(dir.y) > 0.9) this.place('plan', this.orbit.target.clone(), dir, height);
		else this.place('elevation', this.orbit.target.clone(), dir, height);
	}

	setHover(on: boolean) {
		this.hoverWanted = on;
		this.hoverStale = on;
		if (!on) this.events.onHover?.(null);
	}

	// The point (or wall) drawn nearest the cursor at (clientX, clientY), honouring the cuts.
	pick(clientX: number, clientY: number): PickT | null {
		if (!this.points || !this.frame) return null;
		const r = this.canvas.getBoundingClientRect();
		return this.pickTarget
			? this.gpuPick(clientX - r.left, clientY - r.top)
			: this.rayPick(clientX - r.left, clientY - r.top, r);
	}

	// Draw a small window around the cursor with every point writing its world position and
	// index, then read it back: exact, and a few ms even for millions of points.
	private gpuPick(x: number, y: number): PickT | null {
		const target = this.pickTarget!;
		const dpr = this.renderer.getPixelRatio();
		const half = (PICK - 1) / 2;
		const camera = this.camera;
		camera.setViewOffset(
			this.size.x,
			this.size.y,
			this.shift * dpr + x * dpr - half,
			y * dpr - half,
			PICK,
			PICK
		);
		camera.updateProjectionMatrix();
		const background = this.scene.background;
		this.scene.background = null;
		const pointsMaterial = this.points!.material;
		const meshMaterial = this.mesh?.material;
		this.points!.material = this.pickPoints;
		if (this.mesh) this.mesh.material = this.pickWalls;
		const clear = this.renderer.getClearAlpha();
		this.renderer.setClearAlpha(0);
		this.renderer.setRenderTarget(target);
		this.renderer.clear();
		this.renderer.render(this.scene, camera);
		this.renderer.setRenderTarget(null);
		this.renderer.setClearAlpha(clear);
		this.points!.material = pointsMaterial;
		if (this.mesh && meshMaterial) this.mesh.material = meshMaterial;
		this.scene.background = background;
		this.offset(camera);

		const buf = this.pickBuffer;
		this.renderer.readRenderTargetPixels(target, 0, 0, PICK, PICK, buf);
		let best = -1;
		let bestD = Infinity;
		for (let j = 0; j < PICK; j++) {
			for (let i = 0; i < PICK; i++) {
				const k = (j * PICK + i) * 4;
				if (buf[k + 3] === 0) continue;
				const d = (i - half) ** 2 + (j - half) ** 2;
				if (d < bestD) {
					bestD = d;
					best = k;
				}
			}
		}
		if (best < 0) return null;
		const world = new THREE.Vector3(buf[best], buf[best + 1], buf[best + 2]);
		const id = buf[best + 3];
		return { map: this.frame!.toMap(world), index: id > 0 ? Math.round(id) - 1 : null };
	}

	// Without float targets: test every point on the CPU (clicks only).
	private rayPick(x: number, y: number, r: DOMRect): PickT | null {
		const ndc = new THREE.Vector2((x / r.width) * 2 - 1, -(y / r.height) * 2 + 1);
		this.raycaster.setFromCamera(ndc, this.camera);
		this.raycaster.params.Points.threshold = Math.max(this.u.uSize.value, 0.02);
		const targets = [this.points, this.mesh].filter(
			(o): o is PointsT | MeshT => o !== null && o.visible
		);
		const hit = this.raycaster
			.intersectObjects(targets, false)
			.find(
				(h) =>
					this.planes.every((p) => p.distanceToPoint(h.point) >= 0) &&
					(h.object !== this.points || this.kept(h.index ?? -1))
			);
		if (!hit) return null;
		return {
			map: this.frame!.toMap(hit.point),
			index: hit.object === this.points ? (hit.index ?? null) : null
		};
	}

	// Not hidden by the intensity filter (as the shaders' filteredOut).
	private kept(i: number) {
		const v = (this.data?.intensity[i] ?? 0) / 255;
		const [lo, hi] = this.u.uKeep.value.toArray();
		return v >= lo && v <= hi;
	}

	private pointerUp(e: PointerEvent) {
		const d = this.down;
		this.down = null;
		if (!d || e.button !== 0 || this.flying) return;
		if (Math.hypot(e.clientX - d.x, e.clientY - d.y) > CLICK_PX || e.timeStamp - d.t > CLICK_MS)
			return;
		const r = this.canvas.getBoundingClientRect();
		const x = e.clientX - r.left;
		const y = e.clientY - r.top;
		if (this.points && this.gizmoShown && this.gizmo.contains(x, y, r.width, r.height)) {
			const dir = this.gizmo.hit(x, y, r.width, r.height);
			if (dir) this.lookAlong(dir);
			return;
		}
		this.events.onClick?.(this.pick(e.clientX, e.clientY));
	}

	setHoldToMove(on: boolean) {
		this.holdToMove = on;
		if (!on) this.hold = null;
	}

	// One finger may be held to move forward; a second one is a pinch or a pan.
	private touchDown(e: PointerEvent) {
		this.touches.add(e.pointerId);
		const alone = this.touches.size === 1;
		this.hold =
			alone && this.holdToMove && !this.toolActive && this.projection === '3d' && this.points
				? { id: e.pointerId, x: e.clientX, y: e.clientY, t: performance.now(), going: false }
				: null;
	}

	private touchUp(e: PointerEvent) {
		this.touches.delete(e.pointerId);
		if (this.hold?.id === e.pointerId) this.hold = null;
	}

	// Move the camera and what it turns about along the view, faster the longer the finger stays.
	// The speed follows how far off the camera turns about, so it suits close up and far away.
	private moveHeld(dt: number) {
		const h = this.hold;
		if (!h || this.toolActive || this.projection !== '3d') return false;
		const held = (performance.now() - h.t) / 1000;
		if (held < HOLD_MS / 1000) return false;
		if (!h.going) {
			h.going = true;
			this.down = null; // lifting it is no tap
			this.targetAnim = null;
		}
		const dir = new THREE.Vector3();
		this.persp.getWorldDirection(dir);
		const away = this.persp.position.distanceTo(this.orbit.target);
		const step = Math.max(0.5, away * 0.4) * Math.min(3, held) * Math.min(dt, 0.1);
		this.persp.position.addScaledVector(dir, step);
		this.orbit.target.addScaledVector(dir, step);
		return true;
	}

	// Double-click: orbit around the point under the cursor.
	private centreOn(e: MouseEvent) {
		if (this.toolActive || this.flying || this.ride) return;
		const hit = this.pick(e.clientX, e.clientY);
		if (hit) this.lookAt(hit.map);
	}

	startFlying() {
		if (!this.points) return;
		this.stopFollowing(false);
		if (this.projection !== '3d') this.setProjection('3d');
		this.fly.lock();
	}

	private flyStarted() {
		this.flying = true;
		this.orbit.enabled = false;
		this.targetAnim = null;
		this.events.onFly?.(true);
	}

	private flyStopped() {
		if (!this.flying) return;
		this.flying = false;
		this.keys.clear();
		this.orbitAhead();
		this.events.onFly?.(false);
	}

	// Orbit about a point just ahead of the camera, from where it is.
	private orbitAhead() {
		this.orbit.target.copy(this.ahead());
		this.orbit.enabled = true;
		this.orbit.update();
		this.dirty = true;
	}

	// Metres ahead of the camera that orbitAhead turns about: a step in a small map, more in a big one.
	private aheadDistance() {
		return Math.min(3, Math.max(0.5, this.radius / 10));
	}

	private ahead() {
		const dir = new THREE.Vector3();
		this.persp.getWorldDirection(dir);
		return this.persp.position.clone().addScaledVector(dir, this.aheadDistance());
	}

	get following() {
		return this.ride !== null;
	}

	// Ride along the scanner's path: the camera at the scanner, looking the way it went (follow()
	// moves it), turned by dragging, zoomed by scrolling.
	startFollowing() {
		if (!this.points || this.ride || this.flying) return;
		this.targetAnim = null;
		const back = {
			projection: this.projection,
			target: this.orbit.target.clone(),
			dir: this.camera.position.clone().sub(this.orbit.target),
			height: this.visibleHeight()
		};
		const dir = new THREE.Vector3();
		this.camera.getWorldDirection(dir);
		const yaw = Math.atan2(dir.x, dir.z);
		const pitch = Math.asin(THREE.MathUtils.clamp(dir.y, -1, 1));
		this.ride = {
			pos: this.camera.position.clone(),
			want: null,
			yaw,
			pitch,
			wantYaw: yaw,
			wantPitch: pitch,
			lookYaw: 0,
			lookPitch: 0,
			drag: null,
			held: 0,
			movedAt: 0,
			back
		};
		this.orbit.enabled = false;
		this.projection = '3d';
		this.persp.up.set(0, 1, 0);
		this.persp.fov = RIDE_FOV;
		this.u.uMaxSize.value = RIDE_POINT * this.renderer.getPixelRatio();
		this.use(this.persp, 0, Math.PI);
		this.resize();
		this.events.onFollow?.(true);
	}

	// goBack: to the view before riding along; else orbit from where it is.
	stopFollowing(goBack = true) {
		const ride = this.ride;
		if (!ride) return;
		this.ride = null;
		this.persp.fov = FOV;
		this.u.uMaxSize.value = MAX_POINT;
		if (goBack) this.place(ride.back.projection, ride.back.target, ride.back.dir, ride.back.height);
		else {
			this.orbitAhead();
			this.resize();
		}
		this.events.onFollow?.(false);
	}

	// Riding along: the scanner is at `point`, going the way of `heading` (relative to the view's
	// centre, as the path's rows; null: as it was going).
	follow(point: Vec3T, heading: Vec3T | null) {
		const ride = this.ride;
		if (!ride) return;
		const p = this.overlayMap.localToWorld(vec(point));
		if (heading) {
			const d = vec(heading).applyQuaternion(this.overlayMap.quaternion);
			const level = Math.hypot(d.x, d.z);
			// Straight up or down there's no telling which way it faced: as it was.
			if (level > 1e-3) ride.wantYaw = Math.atan2(d.x, d.z);
			ride.wantPitch = Math.atan2(d.y * RIDE_CLIMB, level);
		}
		if (!ride.want || ride.pos.distanceTo(p) > RIDE_JUMP) {
			ride.pos.copy(p);
			ride.yaw = ride.wantYaw;
			ride.pitch = ride.wantPitch;
		}
		if (ride.want && !ride.want.equals(p)) ride.movedAt = performance.now();
		ride.want = p;
		this.dirty = true;
	}

	// Dragging while riding along turns the view, as if pulling the picture round.
	private lookAround(e: PointerEvent) {
		const ride = this.ride;
		if (!ride?.drag) return;
		ride.lookYaw += (e.clientX - ride.drag.x) * LOOK_PER_PX;
		ride.lookPitch += (e.clientY - ride.drag.y) * LOOK_PER_PX;
		// No further than straight up or down, so a drag back turns it at once.
		ride.lookPitch = THREE.MathUtils.clamp(
			ride.lookPitch,
			-MAX_PITCH - ride.pitch,
			MAX_PITCH - ride.pitch
		);
		ride.drag = { x: e.clientX, y: e.clientY };
	}

	private lookedAround() {
		if (!this.ride?.drag) return;
		this.ride.drag = null;
		this.ride.held = LOOK_HOLD;
	}

	private zoomRide(closer: boolean) {
		const fov = this.persp.fov * (closer ? 0.9 : 1.1);
		this.persp.fov = THREE.MathUtils.clamp(fov, 25, 110);
		this.offset(this.persp);
		this.dirty = true;
	}

	// Ease the camera after the scanner, and turn it the way the scanner went, and, a moment after
	// a drag while it plays, back from where the drag turned it.
	private moveRide(ride: RideT, dt: number) {
		if (!ride.want) return false;
		const ease = (seconds: number) => 1 - Math.exp(-dt / seconds);
		ride.pos.lerp(ride.want, ease(RIDE_EASE));
		const turn = ease(RIDE_TURN);
		ride.yaw += wrapAngle(ride.wantYaw - ride.yaw) * turn;
		ride.pitch += (ride.wantPitch - ride.pitch) * turn;
		if (!ride.drag && (ride.held -= dt) <= 0 && performance.now() - ride.movedAt < MOVING_MS) {
			const back = 1 - ease(LOOK_BACK);
			ride.lookYaw = wrapAngle(ride.lookYaw) * back;
			ride.lookPitch *= back;
		}
		const yaw = ride.yaw + ride.lookYaw;
		const pitch = THREE.MathUtils.clamp(ride.pitch + ride.lookPitch, -MAX_PITCH, MAX_PITCH);
		const look = new THREE.Vector3(
			Math.sin(yaw) * Math.cos(pitch),
			Math.sin(pitch),
			Math.cos(yaw) * Math.cos(pitch)
		);
		const cam = this.persp;
		const was = { pos: cam.position.clone(), q: cam.quaternion.clone() };
		cam.position.copy(ride.pos);
		cam.lookAt(look.add(ride.pos));
		return was.pos.distanceToSquared(cam.position) > 1e-10 || was.q.angleTo(cam.quaternion) > 1e-5;
	}

	private moveFly(dt: number) {
		const k = this.keys;
		const dir = new THREE.Vector3();
		this.persp.getWorldDirection(dir);
		const right = new THREE.Vector3().crossVectors(dir, this.persp.up).normalize();
		const move = new THREE.Vector3();
		if (k.has('KeyW') || k.has('ArrowUp')) move.add(dir);
		if (k.has('KeyS') || k.has('ArrowDown')) move.sub(dir);
		if (k.has('KeyD') || k.has('ArrowRight')) move.add(right);
		if (k.has('KeyA') || k.has('ArrowLeft')) move.sub(right);
		if (k.has('KeyE') || k.has('Space')) move.y += 1;
		if (k.has('KeyQ') || k.has('KeyC')) move.y -= 1;
		if (move.lengthSq() === 0) return false;
		const fast = k.has('ShiftLeft') || k.has('ShiftRight') ? 4 : 1;
		this.persp.position.addScaledVector(move.normalize(), this.speed * fast * Math.min(dt, 0.1));
		return true;
	}

	// The view as an image, `scale` times the screen's resolution, without the part under the
	// panel.
	capture(scale = 1) {
		const ratio = this.renderer.getPixelRatio();
		const max = this.renderer.capabilities.maxTextureSize;
		scale = Math.min(scale, max / (window.innerWidth * ratio));
		if (scale !== 1) {
			this.renderer.setPixelRatio(ratio * scale);
			this.resize();
		}
		this.render();
		const k = this.renderer.getPixelRatio();
		const left = Math.round(Math.max(0, -this.shift * 2) * k);
		const out = document.createElement('canvas');
		out.width = this.size.x - left;
		out.height = this.size.y;
		out
			.getContext('2d')!
			.drawImage(this.canvas, left, 0, out.width, out.height, 0, 0, out.width, out.height);
		if (scale !== 1) {
			this.renderer.setPixelRatio(ratio);
			this.resize();
		}
		this.dirty = true;
		return { canvas: out, pixelRatio: k, left: left / k };
	}

	private tick(time: number) {
		this.timer.update(time);
		const dt = this.timer.getDelta();
		let moved = false;
		if (this.flying) {
			moved = this.moveFly(dt);
		} else if (this.ride) {
			moved = this.moveRide(this.ride, dt);
		} else {
			moved = this.moveHeld(dt);
			if (this.targetAnim) {
				const a = this.targetAnim;
				a.t = Math.min(1, a.t + dt / GO_SECONDS);
				const e = 1 - Math.pow(1 - a.t, 3);
				this.orbit.target.lerpVectors(a.from, a.to, e);
				this.orbit.object.position
					.copy(this.orbit.target)
					.add(new THREE.Vector3().lerpVectors(a.offsetFrom, a.offsetTo, e));
				if (a.t >= 1) this.targetAnim = null;
				moved = true;
			}
			moved = this.orbit.update() || moved;
		}
		if (moved || this.dirty) {
			this.dirty = false;
			this.render();
			this.hoverStale = true;
		}
		if (this.moving && !moved) this.events.onRest?.();
		this.moving = moved;
		// What's under the cursor, once the camera is still (at most once a frame).
		if (this.hoverWanted && this.hoverStale && !moved && this.pointer) {
			this.hoverStale = false;
			this.events.onHover?.(this.pick(this.pointer.x, this.pointer.y));
		}
	}

	private render() {
		const r = this.renderer;
		r.setViewport(0, 0, window.innerWidth, window.innerHeight);
		// Point sizes in pixels per metre (see shaders.ts).
		this.u.uScale.value =
			this.camera === this.ortho
				? ((this.size.y * this.ortho.zoom) / (this.ortho.top - this.ortho.bottom)) * LOOK
				: this.size.y * 0.5;
		if (!this.points || !this.rt) {
			r.setRenderTarget(null);
			r.render(this.scene, this.camera);
		} else {
			r.setRenderTarget(this.rt);
			r.render(this.scene, this.camera);
			r.setRenderTarget(null);
			// Read now: a new map changes the near and far planes without the camera changing.
			const edl = this.edlMaterial.uniforms;
			edl.uOrtho.value = this.u.uOrtho.value;
			edl.cameraNear.value = this.camera.near;
			edl.cameraFar.value = this.camera.far;
			r.render(this.quadScene, this.quadCamera);
		}
		if (this.route && this.routeShown) {
			// Riding along, the camera is where the dot would be.
			this.route.rig.visible = this.rigShown && !this.ride;
			r.autoClear = false;
			r.render(this.overlay, this.camera);
			r.autoClear = true;
		}
		if (this.points && this.gizmoShown) this.gizmo.render(r, this.camera, window.innerWidth);
		this.events.onRender?.();
	}
}

// An angle as the same turn between -pi and pi.
function wrapAngle(a: number) {
	return a - 2 * Math.PI * Math.round(a / (2 * Math.PI));
}

function disposeObject(object: PointsT | MeshT) {
	object.removeFromParent();
	object.geometry.dispose();
	object.material.dispose();
}
