// The 3D view: its settings (shown in the panel), the levelling and cuts, what's under the
// cursor, and the Viewer that draws it all. The camera and colouring go into the URL, so a
// reload comes back to the same view.
import { readHash, writeHash } from '#lib/hash.ts';
import { EDITOR } from '#lib/mode.ts';
import type { ColourModeT, MeshHeaderT, ShowT, ViewHeaderT } from '#lib/types/types.ts';
import { turn, type Frame, type LevelT, type Vec3T } from '#lib/viewer/coords.ts';
import {
	clock,
	headingAt,
	readRoute,
	routeAt,
	routeSegments,
	type RouteT
} from '#lib/viewer/route.ts';
import {
	Viewer,
	defaultSlider,
	type CameraT,
	type CutsT,
	type PickT,
	type ProjectionT
} from '#lib/viewer/viewer.ts';

// The point under the cursor, with what's known about it.
export type HoverT = PickT & {
	intensity: number | null;
	source: number | null;
	fit: number | null;
};

const NO_CUTS: CutsT = { above: null, below: null, section: null };
// Intensities (0-1) hidden above and below; null: none.
export type IntensityCutsT = { above: number | null; below: number | null };
const NO_INTENSITY_CUTS: IntensityCutsT = { above: null, below: null };
// The colourings on offer: the website's are height and intensity; scan and fit, which show how
// a merge went, are the editor's.
export const MODES: ColourModeT[] = EDITOR
	? ['height', 'scan', 'intensity', 'fit']
	: ['height', 'intensity'];
const PROJECTIONS: ProjectionT[] = ['3d', 'plan', 'elevation'];
const PLAY_SECONDS = 15; // playing a scan, start to end
// Riding along: times as fast as it was scanned. A walk through a cave goes by at a fast walk.
export const SPEEDS = [1, 2, 4, 8, 16, 32];

class View {
	viewer: Viewer | null = null;
	unsupported = $state(false); // no WebGL
	header = $state.raw<ViewHeaderT | null>(null);
	frame = $state.raw<Frame | null>(null);
	heights = $state.raw<[number, number]>([0, 1]); // the height colours' range, above the start
	extent = $state.raw<[number, number]>([0, 1]); // the lowest and highest point, above the start
	mode = $state<ColourModeT>('height');
	pointSize = 40; // fixed per map, from its point spacing
	showing = $state<ShowT>('walls');
	hasMesh = $state(false); // walls to show
	flying = $state(false);
	projection = $state<ProjectionT>('3d');
	level = $state.raw<LevelT | null>(null);
	cuts = $state.raw<CutsT>(NO_CUTS);
	intensityCuts = $state.raw<IntensityCutsT>(NO_INTENSITY_CUTS);
	hover = $state.raw<HoverT | null>(null);
	fitMax = $state(0.05); // metres at the top of the fit colours
	frameNo = $state(0); // frames drawn: the overlay and scale bar follow it
	scale = $state<number | null>(null); // metres per CSS px, in plan and elevation only
	reveal = $state<number | null>(null); // playing the scan: how far through (null: all of it)
	playing = $state(false);
	route = $state.raw<RouteT | null>(null); // where the scanner went, if its path was saved
	showPath = $state(true);
	following = $state(false); // riding along the scanner's path, seeing it as it scanned
	speed = $state(4); // riding along: one of SPEEDS

	onClick: ((hit: PickT | null) => void) | null = null; // the active tool's (tools.svelte.ts)
	onNewPoints: (() => void) | null = null; // what was marked to delete is gone (cleanup.svelte.ts)
	#scope = '';
	#lastLabels = '';
	#leftInset = 0;
	#gizmo = true;
	#holdToMove = false;
	#hashTimer: ReturnType<typeof setTimeout> | undefined;
	#playFrame = 0;

	attach(canvas: HTMLCanvasElement, onError: (title: string, text: string) => void) {
		try {
			this.viewer = new Viewer(canvas, {
				onFly: (on) => (this.flying = on),
				onFollow: (on) => (this.following = on),
				onError,
				onClick: (hit) => this.onClick?.(hit),
				onHover: (hit) => this.#hovered(hit),
				onRender: () => {
					this.frameNo++;
					this.scale = this.viewer?.metresPerPixel() ?? null;
					this.projection = this.viewer?.projection ?? '3d'; // the axes can change it
				},
				onRest: () => this.#rested()
			});
			this.viewer.setLeftInset(this.#leftInset);
			this.viewer.setGizmo(this.#gizmo);
			this.viewer.setHoldToMove(this.#holdToMove);
			this.viewer.setHover(true); // the point under the cursor is always shown
		} catch (err) {
			console.error(err); // most likely no WebGL, which the page says; else this tells
			this.unsupported = true;
		}
	}

	detach() {
		this.pause();
		this.reveal = null;
		this.viewer?.dispose();
		this.viewer = null;
		this.following = false;
		this.header = this.frame = this.hover = this.route = null;
		this.hasMesh = false;
		this.#lastLabels = '';
		this.onNewPoints?.();
	}

	// Which map is shown (a merge job, or a saved scan). Its levelling is remembered per map for
	// this browser tab; `level` (a saved scan's) wins.
	setScope(scope: string, level: LevelT | null = null) {
		if (scope === this.#scope && !level) return;
		this.#scope = scope;
		this.level = level ?? load<LevelT>(scope, 'level');
		this.cuts = NO_CUTS;
		this.intensityCuts = NO_INTENSITY_CUTS;
	}

	// keepView: the same map after a clean-up or undo, so the camera, colours and point size stay.
	// start: where a new map's camera opens (a published scan's start view), unless a link says.
	show(header: ViewHeaderT, buf: ArrayBuffer, keepView: boolean, start: CameraT | null = null) {
		const viewer = this.viewer;
		if (!viewer) return;
		this.pause(); // other points: shown whole
		this.reveal = null;
		keepView = keepView && this.header !== null;
		if (!keepView) this.pointSize = defaultSlider(header.spacing);
		const many = header.labels.length > 1;
		const usable = (m: ColourModeT) =>
			MODES.includes(m) &&
			!(m === 'intensity' && !header.intensity) &&
			!(m === 'scan' && !many) &&
			!(m === 'fit' && !header.fit);
		let mode = usable(this.mode) ? this.mode : 'height';
		// New files: show which points came from which.
		const labels = header.labels.join('\n');
		if (usable('scan') && this.#lastLabels !== labels) mode = 'scan';
		this.#lastLabels = labels;
		// A link's camera and colours, the first time this map is shown.
		let camera: CameraT | null = null;
		if (!keepView) {
			const hash = readHash();
			const m = hash.get('m') as ColourModeT;
			if (usable(m)) mode = m;
			camera = parseCamera(hash) ?? start;
			this.cuts = NO_CUTS;
			viewer.setCuts(NO_CUTS);
			this.intensityCuts = NO_INTENSITY_CUTS;
			viewer.setIntensityCuts(null, null);
		}
		this.mode = mode;
		viewer.show(header, buf, { keepView, mode, pointSize: this.pointSize, level: this.level });
		this.route = readRoute(header, buf);
		viewer.setRoute(this.route && routeSegments(this.route));
		viewer.setRouteShown(this.showPath);
		if (camera) viewer.setCamera(camera);
		this.projection = viewer.projection;
		this.heights = viewer.heights;
		this.extent = viewer.extent;
		this.frame = viewer.frame;
		this.header = header;
		this.onNewPoints?.();
	}

	// New names for the scans a map was merged from: only the legend and readout use them.
	relabel(labels: string[]) {
		if (!this.header) return;
		this.#lastLabels = labels.join('\n');
		this.header = { ...this.header, labels };
	}

	setMesh(header: MeshHeaderT, buf: ArrayBuffer) {
		this.viewer?.setMesh(header, buf);
		this.hasMesh = true;
	}

	clearMesh() {
		this.viewer?.clearMesh();
		this.hasMesh = false;
	}

	setMode(mode: ColourModeT) {
		this.mode = mode;
		this.viewer?.setMode(mode);
		this.#rested();
	}

	setShow(what: ShowT) {
		this.showing = what;
		this.viewer?.setShow(what);
	}

	setFitMax(metres: number) {
		this.fitMax = metres;
		this.viewer?.setFitMax(metres);
	}

	setLeftInset(px: number) {
		this.#leftInset = px;
		this.viewer?.setLeftInset(px);
	}

	setGizmo(on: boolean) {
		this.#gizmo = on;
		this.viewer?.setGizmo(on);
	}

	setHoldToMove(on: boolean) {
		this.#holdToMove = on;
		this.viewer?.setHoldToMove(on);
	}

	setShowPath(on: boolean) {
		this.showPath = on;
		this.viewer?.setRouteShown(on);
	}

	// The map unveiled as it was recorded: its points appear in the order they were saved (as SLAM
	// recorded them, scan after scan; a merge's one session after another), over PLAY_SECONDS.
	// With a path, by the recording's clock: the scanner walks it, and the points appear as it
	// scanned them. `reveal` is how far through (0-1: the share of the time, or else of the
	// points), or null for all of it: the end is all of it, so playing from there starts over.
	play() {
		if (!this.viewer || !this.header) return;
		cancelAnimationFrame(this.#playFrame); // riding along while it plays plays it again
		this.showPoints();
		let share = this.reveal ?? 0;
		let last = performance.now();
		this.playing = true;
		const step = (now: number) => {
			if (!this.playing) return;
			share = Math.min(1, share + (now - last) / 1000 / this.#playSeconds());
			last = now;
			this.#reveal(share);
			if (share < 1) this.#playFrame = requestAnimationFrame(step);
			else this.playing = false;
		};
		this.#reveal(share);
		this.#playFrame = requestAnimationFrame(step);
	}

	// Start to end: riding along, by the recording's clock; else over PLAY_SECONDS.
	#playSeconds() {
		const r = this.route;
		return this.following && r ? Math.max(r.end - r.start, 0.1) / this.speed : PLAY_SECONDS;
	}

	// Ride along: see the scan from the scanner, the way it went, as it plays; off goes back to
	// the view before.
	follow(on: boolean) {
		if (!this.viewer || !this.route) return;
		if (!on) return this.viewer.stopFollowing();
		this.viewer.startFollowing();
		if (this.viewer.following) this.play();
	}

	faster() {
		this.speed = SPEEDS[(SPEEDS.indexOf(this.speed) + 1) % SPEEDS.length];
	}

	pause() {
		this.playing = false;
		cancelAnimationFrame(this.#playFrame);
	}

	// Dragged to a moment of it: stays there until played, or dragged to the end.
	scrub(share: number) {
		this.pause();
		this.showPoints();
		this.#reveal(share);
	}

	// Playing, filtering by intensity and cleaning up are of the points: walls alone would hide it.
	showPoints() {
		if (this.hasMesh && this.showing === 'walls') this.setShow('points');
	}

	#reveal(share: number | null) {
		if (share !== null && share >= 1) share = null;
		this.reveal = share;
		const viewer = this.viewer;
		if (!viewer) return;
		const at = share === null ? null : this.#routeAt(share);
		viewer.setReveal(share === null ? null : (at?.count ?? share * viewer.pointCount));
		viewer.setRouteProgress(at);
		if (this.following && at) viewer.follow(at.point, headingAt(this.route!, at.time));
	}

	#routeAt(share: number) {
		const route = this.route;
		return route && routeAt(route, route.start + share * (route.end - route.start));
	}

	// How many of the points shown had been scanned by then, a share of the way through.
	pointsBy(share: number) {
		const n = this.viewer?.pointCount ?? 0;
		if (share <= 0) return 0;
		return share >= 1 ? n : Math.round(this.#routeAt(share)?.count ?? share * n);
	}

	// A moment of the scan, as the timeline has it: by the clock, or else how far through.
	moment(share: number) {
		const r = this.route;
		return r ? clock(share * (r.end - r.start)) : `${Math.round(share * 100)}%`;
	}

	setProjection(p: ProjectionT) {
		this.viewer?.setProjection(p);
		this.#rested();
	}

	resetView() {
		this.viewer?.resetView();
		this.#rested();
	}

	camera(): CameraT | null {
		return this.viewer?.getCamera() ?? null;
	}

	setCamera(c: CameraT) {
		this.viewer?.setCamera(c);
		this.#rested();
	}

	startFlying() {
		this.viewer?.startFlying();
	}

	lookAt(p: Vec3T) {
		this.viewer?.lookAt(p);
	}

	// The view in the URL, a moment after the camera stops.
	#rested() {
		clearTimeout(this.#hashTimer);
		this.#hashTimer = setTimeout(() => {
			const c = this.viewer?.getCamera();
			if (!c || !this.header || this.following) return; // a link keeps the view before
			writeHash({
				v: [...c.position, ...c.target, c.height].map((v) => v.toFixed(2)).join(','),
				p: c.projection === '3d' ? null : c.projection,
				m: this.mode
			});
		}, 300);
	}

	setLevel(level: LevelT | null) {
		this.level = level;
		save(this.#scope, 'level', level);
		// The cuts were placed along the old up.
		this.setCuts(NO_CUTS);
		this.viewer?.setLevel(level);
		this.frame = this.viewer?.frame ?? null;
		this.heights = this.viewer?.heights ?? this.heights;
		this.extent = this.viewer?.extent ?? this.extent;
		this.#rested();
	}

	setCuts(cuts: CutsT) {
		this.cuts = cuts;
		this.viewer?.setCuts(cuts);
	}

	setIntensityCuts(cuts: IntensityCutsT) {
		this.intensityCuts = cuts;
		this.viewer?.setIntensityCuts(cuts.below, cuts.above);
		if (cuts.above !== null || cuts.below !== null) this.showPoints();
	}

	// Show only a slab `thickness` thick around height h (the side bar's Slice here).
	sliceAt(h: number, thickness = 0.5) {
		const t = thickness / 2;
		this.setCuts({ ...this.cuts, above: h + t, below: h - t });
	}

	// Slide the height slice (or the one cut there is) up or down by `steps` of its thickness,
	// or of 25 cm when only one side is cut.
	moveSlice(steps: number) {
		const { above, below } = this.cuts;
		if (above === null && below === null) return;
		const d = steps * (above !== null && below !== null ? above - below : 0.25);
		this.setCuts({
			...this.cuts,
			above: above === null ? null : above + d,
			below: below === null ? null : below + d
		});
	}

	placeSection(p: Vec3T, thickness = 0.2) {
		const section = this.viewer?.sectionAt(p, thickness);
		if (section) this.setCuts({ ...this.cuts, section });
	}

	// Slide the section along its normal by `steps` of its thickness.
	moveSection(steps: number) {
		const s = this.cuts.section;
		if (!s) return;
		const d = s.thickness * steps;
		const centre = s.centre.map((v, i) => v + s.normal[i] * d) as Vec3T;
		this.setCuts({ ...this.cuts, section: { ...s, centre } });
	}

	turnSection(degrees: number) {
		const s = this.cuts.section;
		if (!s || !this.frame) return;
		this.setCuts({
			...this.cuts,
			section: { ...s, normal: turn(s.normal, this.frame.up, degrees) }
		});
	}

	setSectionThickness(thickness: number) {
		const s = this.cuts.section;
		if (s) this.setCuts({ ...this.cuts, section: { ...s, thickness } });
	}

	faceSection() {
		if (this.cuts.section) this.viewer?.faceSection(this.cuts.section);
		this.#rested();
	}

	setDrawing(on: boolean) {
		this.viewer?.setDrawing(on);
	}

	setToolActive(on: boolean) {
		if (this.viewer) this.viewer.toolActive = on;
	}

	#hovered(hit: PickT | null) {
		const info = hit?.index != null ? this.viewer?.pointInfo(hit.index) : null;
		this.hover = hit && {
			...hit,
			intensity: info?.intensity ?? null,
			source: info?.source ?? null,
			fit: info?.fit ?? null
		};
	}
}

function parseCamera(hash: URLSearchParams): CameraT | null {
	const v = (hash.get('v') ?? '').split(',').map(Number);
	if (v.length !== 7 || !v.every(Number.isFinite)) return null;
	const p = hash.get('p') as ProjectionT;
	return {
		position: [v[0], v[1], v[2]],
		target: [v[3], v[4], v[5]],
		height: v[6],
		projection: PROJECTIONS.includes(p) ? p : '3d'
	};
}

// Per-map memory for this browser tab.
export function load<T>(scope: string, what: string): T | null {
	try {
		return scope
			? JSON.parse(sessionStorage.getItem(`cave-mapping:${scope}:${what}`) ?? 'null')
			: null;
	} catch {
		return null;
	}
}

export function save(scope: string, what: string, value: unknown) {
	try {
		if (scope) sessionStorage.setItem(`cave-mapping:${scope}:${what}`, JSON.stringify(value));
	} catch {
		// Full, or site data blocked: it just won't be remembered.
	}
}

// "130,559 points, 14.3 × 8.8 × 5.4 m": how many points, and how big its view (once loaded) is.
export function pointsAndSize(points: number, header: Pick<ViewHeaderT, 'min' | 'max'> | null) {
	const size = header?.max.map((v, i) => (v - header.min[i]).toFixed(1)).join(' × ');
	return `${points.toLocaleString()} points${size ? `, ${size} m` : ''}`;
}

export const view = new View();
