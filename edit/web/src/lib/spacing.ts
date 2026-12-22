// The point spacing of a published scan's small copy (cm), as the Publish page slides or types
// it: any from SPACING_MIN to SPACING_MAX to the millimetre, as publish.py takes (the slider goes
// to SLIDER_MAX; coarser ones are typed), and about how many points one keeps before it's made.
import type { SpacingOptionT } from '#lib/types/types.ts';

export const SPACING = 5; // the default, as publish.py's
export const SPACING_MIN = 0.5;
export const SPACING_MAX = 100;
export const SLIDER_MAX = 20;

// A spacing slid or typed, as publish.py takes it: to the millimetre, within the range. Null if
// it isn't a number.
export function toSpacing(cm: number): number | null {
	if (!Number.isFinite(cm)) return null;
	return Math.min(SPACING_MAX, Math.max(SPACING_MIN, Math.round(cm * 10) / 10));
}

// The spacing to start from for a scan published at `cm`: the same, or the default for one
// published before spacings, which kept a percentage of its points instead.
export const startSpacing = (cm: number | undefined) => (cm && toSpacing(cm) === cm ? cm : SPACING);

// "2.5 cm", "5 cm".
export const cmText = (cm: number) => `${Number(cm.toFixed(1))} cm`;

// About how many points a spacing keeps, from the counts made at others (the manifest's
// options), at most `total`. On surfaces the count goes roughly as 1 / spacing², but flattens
// where the spacing nears the scan's own, so it's interpolated between the two nearest counts
// on a log-log scale (and extrapolated past them along the nearest two). Null with no counts.
export function estimate(options: SpacingOptionT[], cm: number, total: number): number | null {
	const o = options.filter((x) => x.points > 0).sort((a, b) => a.spacing - b.spacing);
	if (!o.length) return null;
	const exact = o.find((x) => x.spacing === cm);
	if (exact) return Math.min(total, exact.points);
	const i = o.findIndex((x) => x.spacing > cm);
	const at = i < 0 ? o.length - 1 : Math.max(1, i); // the upper of the two used
	const [a, b] = [o[at - 1], o[at]];
	const slope =
		a && b && a.points !== b.points
			? Math.log(b.points / a.points) / Math.log(b.spacing / a.spacing)
			: -2;
	const from = a ?? b;
	return Math.min(total, Math.round(from.points * (cm / from.spacing) ** slope));
}
