// Where the scanner went (view.json's path): the rows of its path, and for each how many of the
// points, in the order they were recorded, it had scanned by then. Playing a scan with a path
// follows the recording's clock: the scanner walks the line, and the points appear as it got them.
import type { ViewHeaderT } from '#lib/types/types.ts';
import type { Vec3T } from './coords';

export type RouteT = {
	xyz: Float32Array; // 3 per row, relative to the view's centre
	time: Float32Array; // seconds
	counts: Uint32Array; // points scanned by each row
	breaks: Set<number>; // rows that start another part (not joined to the row before)
	start: number;
	end: number;
};

type RouteAtT = {
	time: number; // seconds
	count: number; // points scanned by then
	point: Vec3T; // where the scanner was, relative to the view's centre
	row: number; // the last row it had reached: the line is drawn to there
};

const rowAt = (xyz: Float32Array, i: number): Vec3T => [xyz[3 * i], xyz[3 * i + 1], xyz[3 * i + 2]];

// f of the way from p to q.
const lerp3 = (p: Vec3T, q: Vec3T, f: number) => p.map((v, i) => v + f * (q[i] - v)) as Vec3T;

export function readRoute(header: ViewHeaderT, buf: ArrayBuffer): RouteT | null {
	const p = header.path;
	if (!p || p.count < 1 || p.offset % 4 || p.offset + 20 * p.count > buf.byteLength) return null;
	const k = p.count;
	return {
		xyz: new Float32Array(buf, p.offset, 3 * k),
		time: new Float32Array(buf, p.offset + 12 * k, k),
		counts: new Uint32Array(buf, p.offset + 16 * k, k),
		breaks: new Set(p.breaks ?? []),
		start: p.start,
		end: p.end
	};
}

// The line as pieces: each a pair of rows (6 floats), with the row it ends at, in order.
export function routeSegments(route: RouteT) {
	const k = route.time.length;
	const ends: number[] = [];
	for (let i = 1; i < k; i++) if (!route.breaks.has(i)) ends.push(i);
	const positions = new Float32Array(ends.length * 6);
	ends.forEach((e, j) => {
		positions.set(route.xyz.subarray(3 * (e - 1), 3 * e + 3), 6 * j);
	});
	return { positions, ends: Uint32Array.from(ends) };
}
export type SegmentsT = ReturnType<typeof routeSegments>;

// How many of the values, in ascending order, are at most `value`.
function countUpTo(sorted: ArrayLike<number>, value: number) {
	let lo = 0;
	let hi = sorted.length;
	while (lo < hi) {
		const mid = (lo + hi) >> 1;
		if (sorted[mid] <= value) lo = mid + 1;
		else hi = mid;
	}
	return lo;
}

// How many of the pieces end at or before `row`.
export const segmentsTo = (ends: Uint32Array, row: number) => countUpTo(ends, row);

// Where the scanner was at `time` (s), and how many points it had scanned by then: in between
// rows, part of the way along (but not across a gap between parts).
export function routeAt(route: RouteT, time: number): RouteAtT {
	const { time: t, counts, xyz } = route;
	const k = t.length;
	const lo = countUpTo(t, time); // the first row after `time`
	if (lo === 0) return { time: t[0], count: counts[0], point: rowAt(xyz, 0), row: 0 };
	if (lo === k)
		return { time: t[k - 1], count: counts[k - 1], point: rowAt(xyz, k - 1), row: k - 1 };
	const a = lo - 1;
	const f = (time - t[a]) / Math.max(t[lo] - t[a], 1e-9);
	const count = Math.round(counts[a] + f * (counts[lo] - counts[a]));
	if (route.breaks.has(lo)) return { time, count, point: rowAt(xyz, a), row: a };
	return { time, count, point: lerp3(rowAt(xyz, a), rowAt(xyz, lo), f), row: a };
}

// Which way the scanner was going at `time`: from `reach` metres back along its path to `reach`
// metres on, within its part, so a step or a wobble doesn't swing it; null where that part is too
// short to tell. Not normalised.
export function headingAt(route: RouteT, time: number, reach = 1.5): Vec3T | null {
	const at = routeAt(route, time);
	const ahead = walk(route, at, 1, reach);
	const behind = walk(route, at, -1, reach);
	const d = [0, 1, 2].map((i) => ahead[i] - behind[i]) as Vec3T;
	return Math.hypot(...d) < 0.2 ? null : d;
}

// The point `reach` metres along the path from `at`, forward (step 1) or back (-1), or where its
// part ends before that.
function walk(route: RouteT, at: RouteAtT, step: 1 | -1, reach: number) {
	const { xyz, breaks } = route;
	let from = at.point;
	let left = reach;
	for (let i = step > 0 ? at.row + 1 : at.row; i >= 0 && i < route.time.length; i += step) {
		// `at` lies between its row and the next, so its own row is always of its part.
		const joined = step > 0 ? !breaks.has(i) : i === at.row || !breaks.has(i + 1);
		if (!joined) break;
		const q = rowAt(xyz, i);
		const d = Math.hypot(q[0] - from[0], q[1] - from[1], q[2] - from[2]);
		if (d >= left) return lerp3(from, q, left / d);
		left -= d;
		from = q;
	}
	return from;
}

// 75 s as 1:15, an hour and more as 1:02:03.
export function clock(seconds: number) {
	const s = Math.max(0, Math.round(seconds));
	const pad = (n: number) => String(n).padStart(2, '0');
	const h = Math.floor(s / 3600);
	const m = Math.floor((s % 3600) / 60);
	return h ? `${h}:${pad(m)}:${pad(s % 60)}` : `${m}:${pad(s % 60)}`;
}
