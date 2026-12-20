// Which points an outline drawn on the view takes in. The server works it out again for every
// point of the map (finish.py's inside), from these same outlines: the two must agree.
import type { Vec3T } from './coords';

// What was hidden as it was drawn, which an outline leaves alone.
type SeenT = {
	planes: [...Vec3T, number][]; // hiding where x·n + w < 0, in the points' own coordinates
	shades: [number, number]; // the intensities shown, 0-1
	shown: number | null; // how many points were shown, in the order recorded; null: all
};

export type OutlineT = SeenT &
	(
		| { op: 'invert' }
		| {
				op: 'add' | 'take';
				matrix: number[]; // 4x4, column-major: from the points' coordinates to clip space
				polygon: [number, number][]; // corners in clip space (-1 to 1, y up)
		  }
	);

// Change the marks (0 or 1 a point) by one more outline; pos: 3 a point, relative to the view's
// centre. Returns how many are marked.
export function choose(
	marks: Uint8Array,
	pos: Float32Array,
	intensity: Uint8Array,
	outline: OutlineT
) {
	const { planes } = outline;
	const [low, high] = outline.shades;
	const shown = Math.min(marks.length, outline.shown ?? Infinity);
	const within = outline.op === 'invert' ? null : insideOf(outline.matrix, outline.polygon);
	const mark = outline.op === 'take' ? 0 : 1;
	let count = 0;
	for (let i = 0; i < marks.length; i++) {
		const x = pos[3 * i];
		const y = pos[3 * i + 1];
		const z = pos[3 * i + 2];
		const shade = intensity[i] / 255;
		const seen =
			i < shown &&
			shade >= low &&
			shade <= high &&
			planes.every(([a, b, c, w]) => x * a + y * b + z * c + w >= 0);
		if (seen) {
			if (!within) marks[i] ^= 1;
			else if (within(x, y, z)) marks[i] = mark;
		}
		count += marks[i];
	}
	return count;
}

function insideOf(m: number[], polygon: [number, number][]) {
	const xs = polygon.map((p) => p[0]);
	const ys = polygon.map((p) => p[1]);
	const [left, right] = [Math.min(...xs), Math.max(...xs)];
	const [bottom, top] = [Math.min(...ys), Math.max(...ys)];
	const n = polygon.length;
	return (x: number, y: number, z: number) => {
		const w = x * m[3] + y * m[7] + z * m[11] + m[15];
		if (w <= 0) return false;
		const px = (x * m[0] + y * m[4] + z * m[8] + m[12]) / w;
		const py = (x * m[1] + y * m[5] + z * m[9] + m[13]) / w;
		if (px < left || px > right || py < bottom || py > top) return false;
		if (Math.abs((x * m[2] + y * m[6] + z * m[10] + m[14]) / w) > 1) return false;
		// Inside, an odd number of edges are to its right.
		let odd = false;
		for (let i = 0, j = n - 1; i < n; j = i++) {
			const ay = ys[i];
			const by = ys[j];
			if (ay > py !== by > py && px < ((xs[j] - xs[i]) * (py - ay)) / (by - ay) + xs[i]) odd = !odd;
		}
		return odd;
	};
}

// A drawn line with the corners that bend it by less than `slack` left out (Douglas-Peucker):
// every point of the map is tested against every edge.
export function simplify(line: [number, number][], slack: number): [number, number][] {
	if (line.length < 3) return line;
	const [ax, ay] = line[0];
	const [bx, by] = line[line.length - 1];
	const length = Math.hypot(bx - ax, by - ay);
	let far = 0;
	let at = 0;
	for (let i = 1; i < line.length - 1; i++) {
		const [x, y] = line[i];
		const d =
			length < 1e-9
				? Math.hypot(x - ax, y - ay)
				: Math.abs((bx - ax) * (ay - y) - (ax - x) * (by - ay)) / length;
		if (d > far) [far, at] = [d, i];
	}
	if (far <= slack) return [line[0], line[line.length - 1]];
	return [
		...simplify(line.slice(0, at + 1), slack).slice(0, -1),
		...simplify(line.slice(at), slack)
	];
}
