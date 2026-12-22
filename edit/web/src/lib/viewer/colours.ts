// Colours shared by the 3D view and its legend.

type RgbT = [number, number, number];

// The same blue-cyan-green-yellow-red ramp as merged.ply (cloudio.height_colours).
export const RAMP: RgbT[] = [
	[0.19, 0.07, 0.99],
	[0.07, 0.75, 0.93],
	[0.25, 0.85, 0.35],
	[0.98, 0.83, 0.12],
	[0.85, 0.15, 0.1]
];

// One colour per input file, for colouring by scan.
export const PALETTE = [
	'#3fb6a8',
	'#f08a4b',
	'#8e9cf5',
	'#e8c547',
	'#e26d9b',
	'#6fd08c',
	'#5ab4f0',
	'#d95f4f',
	'#b38be0',
	'#c8c8c8'
];

// For the side bar (RangeBar): the ramp as CSS colours, lowest first; and the shader's greys for
// intensity, from none at the bottom to the most.
export const RAMP_CSS = RAMP.map((s) => `rgb(${s.map((v) => Math.round(v * 255)).join(',')})`);
export const INTENSITY_CSS = 'linear-gradient(to top, rgb(35,35,43), rgb(255,255,250))';

// Viridis (perceptually even, colour-blind safe) for the fit colouring: a polynomial in t, lowest
// power first, per channel. The shader (shaders.ts) evaluates the same one.
export const VIRIDIS = [
	[0.2777273272234177, 0.005407344544966578, 0.3340998053353061],
	[0.1050930431085774, 1.404613529898575, 1.384590162594685],
	[-0.3308618287255563, 0.214847559468213, 0.09509516302823659],
	[-4.634230498983486, -5.799100973351585, -19.33244095627987],
	[6.228269936347081, 14.17993336680509, 56.69055260068105],
	[4.776384997670288, -13.74514537774601, -65.35303263337234],
	[-5.435455855934631, 4.645852612178535, 26.3124352495832]
];
export const viridis = (t: number): RgbT =>
	[0, 1, 2].map((k) =>
		Math.round(
			255 *
				Math.min(
					1,
					Math.max(
						0,
						VIRIDIS.reduceRight((acc, c) => acc * t + c[k], 0)
					)
				)
		)
	) as RgbT;
export const VIRIDIS_CSS = `linear-gradient(to right, ${[0, 0.25, 0.5, 0.75, 1]
	.map((t) => `rgb(${viridis(t).join(',')})`)
	.join(', ')})`;
export const NO_FIT_CSS = 'rgb(107,107,107)';

export const hexRgb = (hex: string): RgbT =>
	[1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16)) as RgbT;
