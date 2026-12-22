// view.bin and mesh.bin (viewdata.py) as typed arrays over their bytes; the layouts are in
// types.ts beside their headers. A file too short for its header throws a RangeError.
import type { MeshHeaderT, ViewHeaderT } from '#lib/types/types.ts';

// The points: xyz relative to the centre, then a byte each of intensity, scan and (with a fit
// summary) fit. The scanner's path, after them, is route.ts's.
export function readView(header: ViewHeaderT, buf: ArrayBuffer) {
	const n = header.shown;
	return {
		pos: new Float32Array(buf, 0, n * 3),
		intensity: new Uint8Array(buf, n * 12, n),
		source: new Uint8Array(buf, n * 13, n),
		fit: header.fit ? new Uint8Array(buf, n * 14, n) : null
	};
}

// The walls: vertex xyz relative to the centre, triangle corners, then intensity and scan per
// vertex.
export function readMesh(header: MeshHeaderT, buf: ArrayBuffer) {
	const { vertices: v, triangles: t } = header;
	const at = v * 12 + t * 12;
	return {
		pos: new Float32Array(buf, 0, v * 3),
		index: new Uint32Array(buf, v * 12, t * 3),
		intensity: new Uint8Array(buf, at, v),
		source: new Uint8Array(buf, at + v, v)
	};
}

// Its length in bytes.
export const meshBytes = ({ vertices: v, triangles: t }: MeshHeaderT) => v * 14 + t * 12;
