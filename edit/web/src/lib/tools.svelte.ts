// The tools that take clicks on the map: measuring, markers, levelling from three floor points,
// placing a cross-section, and drawing round an area (cleanup.svelte.ts). One at a time; Esc always leaves. Measurements and markers are in
// map coordinates. Measurements are remembered per map for this browser tab. Markers are the
// scan's, kept wherever the map's MarkerStoreT says: they're changed only on the Publish page, as
// they go online with what's shown there, not with the points. A marker can have photos, by name.
import { smallPhoto } from '#lib/files.ts';
import { load, save } from '#lib/storage.ts';
import type { SavedMarkerT } from '#lib/types/types.ts';
import { view } from '#lib/view.svelte.ts';
import { split, upFromPoints, vec, type Vec3T } from '#lib/viewer/coords.ts';
import type { PickT } from '#lib/viewer/viewer.ts';

export type ToolT = 'none' | 'measure' | 'marker' | 'level' | 'section' | 'area';
export type MeasureT = { id: number; points: Vec3T[] };
export type MarkerT = { id: number; name: string; note: string; p: Vec3T; photos: string[] };

// Where a map's markers are: a link to each photo, by its name; and, where they can be changed,
// where a new photo is sent (which answers with the name it's kept under) and where they're kept.
export type MarkerStoreT = {
	url: (name: string) => string;
	add?: (photo: Blob) => Promise<string>;
	save?: (markers: SavedMarkerT[]) => Promise<void>;
};

// A measurement's name, on the map and in the list: A to Z, then A1 to Z1, and so on.
export const letter = (i: number) =>
	String.fromCharCode(65 + (i % 26)) + (i >= 26 ? Math.floor(i / 26) : '');

export const MARKER_PHOTOS = 50; // photos on one marker, at most (info.py's)

// A camera, as an SVG path on a 24 px grid (drawn with a stroke): a marker with photos.
export const CAMERA =
	'M3 8.5A2 2 0 0 1 5 6.5h2.5L9 4.5h6l1.5 2H19a2 2 0 0 1 2 2V17a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2zM12 16a3.25 3.25 0 1 0 0-6.5 3.25 3.25 0 0 0 0 6.5z';

// Saved markers (a saved scan's, or a published scan's, whose photos are files) as the tools
// keep them.
export const asMarkers = (
	list: { name: string; note?: string; p: Vec3T; photos?: (string | { name: string })[] }[]
): MarkerT[] =>
	list.map((m, i) => ({
		id: i + 1,
		name: m.name,
		note: m.note ?? '',
		p: m.p,
		photos: (m.photos ?? []).map((f) => (typeof f === 'string' ? f : f.name))
	}));

export const HINTS: Partial<Record<ToolT, string>> = {
	measure: 'Click points to measure · Backspace takes back the last · Enter finishes · Esc stops',
	marker: 'Click where the marker goes · Esc stops',
	level: 'Click three points on floor you know is level · Backspace takes one back · Esc stops',
	section: 'Click a point in the passage: the section goes across your view there · Esc stops'
};

class Tools {
	tool = $state<ToolT>('none');
	measures = $state<MeasureT[]>([]);
	drawing = $state(false); // the last measurement is still taking points
	markers = $state<MarkerT[]>([]);
	pending = $state.raw<Vec3T | null>(null); // a marker waiting for its name
	levelPoints = $state.raw<Vec3T[]>([]);
	levelTilt = $state<number | null>(null); // degrees the last levelling turned the map by
	note = $state(''); // a short message over the view
	canEdit = $state(false); // a map being edited, outside its View tab
	canMark = $state(false); // markers can be changed: the Publish page's, signed in
	store = $state.raw<MarkerStoreT | null>(null); // where this map's markers are
	adding = $state(0); // photos being made small and sent
	saving = $state(false); // markers being kept
	photoError = $state<string | null>(null);
	saveError = $state<string | null>(null);
	showing = $state.raw<{ id: number; i: number } | null>(null); // the marker photo open

	#scope = '';
	#editable = false; // the map can be levelled and cleaned up: one being edited
	#locked = false; // looking only (lock)
	#nextId = 1;
	#noteTimer: ReturnType<typeof setTimeout> | undefined;
	#run = 0; // photos being sent, and markers being kept, belong to this map while it's the same
	#keepAgain = false; // the markers changed while being kept

	constructor() {
		view.onClick = (hit) => this.#click(hit);
	}

	// A new map: its own measurements, and the scan's markers (none for a new merge) with where
	// they're kept. editable: it's being edited, so it can be levelled and cleaned up.
	setScope(
		scope: string,
		editable: boolean,
		markers: MarkerT[] = [],
		store: MarkerStoreT | null = null
	) {
		this.use('none');
		this.#scope = scope;
		this.#editable = editable;
		this.store = store;
		this.#allow();
		this.measures = load<{ measures: MeasureT[] }>(scope, 'notes')?.measures ?? [];
		this.markers = markers.map((m) => ({ ...m }));
		this.#nextId =
			Math.max(0, ...this.measures.map((m) => m.id), ...this.markers.map((m) => m.id)) + 1;
		this.levelTilt = null;
		this.#run++;
		this.adding = 0;
		this.saving = false;
		this.#keepAgain = false;
		this.photoError = this.saveError = null;
		this.showing = null;
	}

	clear() {
		this.use('none');
		this.measures = [];
		this.markers = [];
		this.levelTilt = null;
		this.showing = null;
		this.#store();
	}

	#store() {
		save(this.#scope, 'notes', { measures: $state.snapshot(this.measures) });
	}

	// Markers changed: kept where the store says, one save at a time, then the latest again if
	// they changed meanwhile, so the last one kept is them as they are.
	async #keep() {
		const save = this.store?.save;
		if (!save) return;
		if (this.saving) {
			this.#keepAgain = true;
			return;
		}
		const run = this.#run;
		this.saving = true;
		try {
			do {
				this.#keepAgain = false;
				const list = $state.snapshot(this.markers);
				await save(list.map(({ name, note, p, photos }) => ({ name, note, p, photos })));
			} while (this.#keepAgain && run === this.#run);
			if (run === this.#run) this.saveError = null;
		} catch (err) {
			const why = err instanceof Error ? err.message : String(err);
			if (run === this.#run) this.saveError = `Couldn’t keep the markers: ${why}`;
		} finally {
			if (run === this.#run) this.saving = false;
		}
	}

	// Looking only (on): the View tab of a map being edited, or the Publish page signed out.
	lock(on: boolean) {
		this.#locked = on;
		this.#allow();
	}

	#allow() {
		this.canEdit = this.#editable && !this.#locked;
		this.canMark = Boolean(this.store?.save) && !this.#locked;
		if (!this.#allowed(this.tool)) this.use('none');
	}

	#allowed(tool: ToolT) {
		if (tool === 'marker') return this.canMark;
		return this.canEdit || (tool !== 'level' && tool !== 'area');
	}

	// Switch to a tool, or (the same one again, or 'none') back to just looking.
	use(tool: ToolT) {
		if (tool !== 'none' && (!view.header || view.flying)) return;
		if (!this.#allowed(tool)) return;
		this.#finishDrawing();
		this.pending = null;
		this.levelPoints = [];
		this.tool = this.tool === tool ? 'none' : tool;
		view.setToolActive(this.tool !== 'none');
		view.setDrawing(this.tool === 'area');
	}

	escape() {
		if (this.showing) this.showing = null;
		else if (this.pending) this.pending = null;
		else this.use('none');
	}

	say(text: string) {
		this.note = text;
		clearTimeout(this.#noteTimer);
		this.#noteTimer = setTimeout(() => (this.note = ''), 2500);
	}

	// An insecure page (plain http) has no clipboard, and the browser may refuse.
	async copy(text: string) {
		try {
			await navigator.clipboard.writeText(text);
			this.say('Copied');
		} catch {
			this.say("Couldn't copy");
		}
	}

	#click(hit: PickT | null) {
		if (this.tool === 'none' || this.tool === 'area') return;
		if (!hit) return this.say('No point here');
		if (this.tool === 'measure') this.#measurePoint(hit.map);
		else if (this.tool === 'marker') this.pending = hit.map;
		else if (this.tool === 'level') this.#levelPoint(hit.map);
		else if (this.tool === 'section') {
			view.placeSection(hit.map, view.cuts.section?.thickness ?? 0.2);
			this.use('none');
		}
	}

	#measurePoint(p: Vec3T) {
		const m = this.drawing ? this.measures.at(-1) : null;
		if (!m) {
			this.measures.push({ id: this.#nextId++, points: [p] });
			this.drawing = true;
		} else if (vec(m.points.at(-1)!).distanceTo(vec(p)) > 1e-4) {
			m.points.push(p); // (not a double-click's second click on the same point)
		}
		this.#store();
	}

	// Enter: this measurement is done; the next click starts another.
	finish() {
		this.#finishDrawing();
	}

	#finishDrawing() {
		if (!this.drawing) return;
		this.drawing = false;
		if ((this.measures.at(-1)?.points.length ?? 0) < 2) this.measures.pop();
		this.#store();
	}

	// Backspace: take back the last point.
	back() {
		if (this.tool === 'level') {
			this.levelPoints = this.levelPoints.slice(0, -1);
		} else if (this.tool === 'measure' && this.drawing) {
			const m = this.measures.at(-1)!;
			m.points.pop();
			if (!m.points.length) {
				this.measures.pop();
				this.drawing = false;
			}
			this.#store();
		}
	}

	removeMeasure(id: number) {
		if (this.drawing && this.measures.at(-1)?.id === id) this.drawing = false;
		this.measures = this.measures.filter((m) => m.id !== id);
		this.#store();
	}

	clearMeasures() {
		this.drawing = false;
		this.measures = [];
		this.#store();
	}

	// Total length, and (when levelled) the level and vertical parts of a straight measurement.
	lengths(m: MeasureT) {
		const frame = view.frame;
		if (!frame || m.points.length < 2) return null;
		const parts = m.points.slice(1).map((p, i) => split(m.points[i], p, frame));
		const total = parts.reduce((sum, s) => sum + s.length, 0);
		return { total, parts, levelled: frame.levelled };
	}

	// The marker waiting for its name, added; with photos, those go on it as they're sent.
	addMarker(name: string, note = '', photos: File[] = []) {
		if (!this.pending) return;
		const id = this.#nextId++;
		this.markers.push({
			id,
			name: name.trim() || `${photos.length ? 'Photo' : 'Marker'} ${id}`,
			note: note.trim(),
			p: this.pending,
			photos: []
		});
		this.pending = null;
		this.#keep();
		if (photos.length) this.addPhotos(id, photos);
	}

	#marker(id: number | undefined) {
		return this.markers.find((x) => x.id === id);
	}

	renameMarker(id: number, name: string) {
		const m = this.#marker(id);
		if (m && name.trim()) m.name = name.trim();
		this.#keep();
	}

	removeMarker(id: number) {
		this.markers = this.markers.filter((m) => m.id !== id);
		if (this.showing?.id === id) this.showing = null;
		this.#keep();
	}

	get canAddPhotos() {
		return this.canMark && Boolean(this.store?.add);
	}

	photoUrl(name: string) {
		return this.store?.url(name) ?? '';
	}

	// Photos for a marker, each made small, sent, then put on it, in the order chosen.
	async addPhotos(id: number, files: File[]) {
		const add = this.store?.add;
		if (!add || !this.canMark || !files.length) return;
		const run = this.#run;
		this.photoError = null;
		this.adding += files.length;
		for (const [i, file] of files.entries()) {
			try {
				const m = this.#marker(id);
				if (!m) throw new Error('its marker was deleted');
				if (m.photos.length >= MARKER_PHOTOS)
					throw new Error(`a marker takes ${MARKER_PHOTOS} photos at most`);
				const name = await add(await smallPhoto(file));
				if (run !== this.#run) return; // another map now
				const now = this.#marker(id);
				if (!now) throw new Error('its marker was deleted');
				now.photos.push(name);
				this.#keep();
			} catch (err) {
				if (run !== this.#run) return;
				const why = err instanceof Error ? err.message : String(err);
				this.photoError = `Couldn’t add ${file.name}: ${why}`;
				if (!this.markers.some((x) => x.id === id)) {
					this.adding -= files.length - i;
					return;
				}
			}
			this.adding--;
		}
	}

	removePhoto(id: number, name: string) {
		const m = this.#marker(id);
		if (!m || !this.canMark) return;
		m.photos = m.photos.filter((n) => n !== name);
		this.#keep();
		const s = this.showing;
		if (s?.id === id)
			this.showing = m.photos.length ? { id, i: Math.min(s.i, m.photos.length - 1) } : null;
	}

	// Open a marker's photos over the view, at the i-th; step through them; close them.
	showPhotos(id: number, i = 0) {
		const m = this.#marker(id);
		if (m?.photos.length) this.showing = { id, i: Math.min(i, m.photos.length - 1) };
	}

	stepPhoto(by: number) {
		const s = this.showing;
		const n = this.#marker(s?.id)?.photos.length ?? 0;
		if (s && n) this.showing = { id: s.id, i: (s.i + by + n) % n };
	}

	#levelPoint(p: Vec3T) {
		this.levelPoints = [...this.levelPoints, p];
		if (this.levelPoints.length < 3) return;
		const r = upFromPoints(this.levelPoints, view.frame?.up.toArray() ?? [0, 0, 1]);
		this.levelPoints = [];
		if (!r.up) return this.say(r.error ?? "Can't level from those points");
		this.use('none');
		view.setLevel({ up: r.up, from: 'points' });
		this.levelTilt = r.tilt;
	}

	unlevel() {
		view.setLevel(null);
		this.levelTilt = null;
	}
}

export const tools = new Tools();
