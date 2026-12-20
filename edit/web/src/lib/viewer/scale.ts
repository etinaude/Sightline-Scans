// The scale bar under plan and elevation views.

// A tidy length for a scale bar about `px` pixels long: 1, 2 or 5 times a power of ten.
export function niceLength(metresPerPx: number, px: number) {
	const raw = metresPerPx * px;
	const p = Math.pow(10, Math.floor(Math.log10(raw)));
	const m = [5, 2, 1].map((k) => k * p).find((v) => v <= raw) ?? p;
	return { metres: m, px: m / metresPerPx };
}
