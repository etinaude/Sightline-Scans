// The GPU side of the viewer. Colours are worked out in the shaders from each point's height,
// scan, intensity and fit, so switching the colouring or the height range is a uniform change.
// Points and walls share the colour code, so they always agree.
import * as THREE from 'three';
import { PALETTE, RAMP, VIRIDIS, hexRgb } from './colours';

export const MODES = { height: 0, scan: 1, intensity: 2, fit: 3 } as const;

// Fit values (view.bin's fit byte, viewdata.py): 0-254 is 0-10 cm on a square-root scale, 255 is
// "no overlap, so not checked".
export const FIT_MAX_M = 0.1;
export const NO_FIT = 255;
export const fitCm = (byte: number) => (byte / 254) ** 2 * (FIT_MAX_M * 100);

const COLOUR = /* glsl */ `
uniform int uMode;
uniform vec3 uUp;          // up, in the map frame the positions are in
uniform vec2 uRange;       // heights (along uUp, relative to the centre) the ramp spans
uniform float uFitMax;     // metres at the top of the fit ramp
uniform sampler2D tRamp;
uniform sampler2D tPalette;
uniform int uPaletteSize;

vec3 viridis(float t) {
${VIRIDIS.map((c, i) => `  const vec3 c${i} = vec3(${c.join(', ')});`).join('\n')}
  return c0 + t * (c1 + t * (c2 + t * (c3 + t * (c4 + t * (c5 + t * c6)))));
}

vec3 colourOf(vec3 p, float intensity, float source, float fit) {
  if (uMode == 1) return texelFetch(tPalette, ivec2(int(source + 0.5) % uPaletteSize, 0), 0).rgb;
  if (uMode == 2) {
    float g = (35.0 + 220.0 * pow(intensity, 0.8)) / 255.0;
    return vec3(g, g, g * 0.94 + 10.0 / 255.0);
  }
  if (uMode == 3) {
    if (fit > 254.5 / 255.0) return vec3(0.42);
    float f = fit * 255.0 / 254.0;
    return viridis(clamp(f * f * ${FIT_MAX_M.toFixed(3)} / uFitMax, 0.0, 1.0));
  }
  float t = clamp((dot(p, uUp) - uRange.x) / max(uRange.y - uRange.x, 1e-6), 0.0, 1.0);
  return texture2D(tRamp, vec2(0.5 / 256.0 + t * 255.0 / 256.0, 0.5)).rgb;
}
`;

// Point size: uSize metres across; uScale px per metre at 1 m (Viewer.render sets it, so plan
// and elevation draw points as big as 3D).
const POINT_SIZE = /* glsl */ `
uniform float uSize;
uniform float uScale;
uniform float uOrtho;
uniform float uMaxSize;
float pointSize(vec4 mvPosition) {
  return clamp(uSize * uScale / mix(-mvPosition.z, 1.0, uOrtho), 1.5, uMaxSize);
}
`;

// The intensity filter: points outside uKeep (0-1) are put beyond the far plane, so they're
// neither drawn nor picked.
const KEEP = /* glsl */ `
uniform vec2 uKeep;
bool filteredOut(float intensity) { return intensity < uKeep.x || intensity > uKeep.y; }
`;
const HIDE = /* glsl */ `
  if (filteredOut(intensity)) {
    gl_Position = vec4(0.0, 0.0, 2.0, 1.0);
    gl_PointSize = 0.0;
    return;
  }
`;

const ROUND = /* glsl */ `
  vec2 c = gl_PointCoord - 0.5;
  if (dot(c, c) > 0.25) discard;
`;

const MARKED = 'vec3(1.0, 0.302, 0.239)'; // $removed in variables.scss

const POINTS_VERTEX = /* glsl */ `
#include <common>
#include <clipping_planes_pars_vertex>
attribute float intensity;
attribute float source;
attribute float fit;
attribute float marked;    // about to be deleted: red (0 without the attribute)
uniform bool uMarking;     // some are
uniform float uReveal;     // playing the scan: how many points are drawn (the draw range's)
uniform float uFresh;      // and how many of the newest of those show brighter (0: none)
varying vec3 vColour;
${COLOUR}
${POINT_SIZE}
${KEEP}
void main() {
  ${HIDE}
  vColour = colourOf(position, intensity, source, fit);
  // The height colours have a red of their own, so what stays is greyed.
  if (uMarking) vColour = vec3(0.12 + 0.5 * dot(vColour, vec3(0.30, 0.59, 0.11)));
  if (marked > 0.0) vColour = ${MARKED};
  if (uFresh > 0.0 && marked == 0.0) {
    // Points are in the order they were recorded, so the last drawn are the newest.
    float age = clamp((uReveal - float(gl_VertexID)) / uFresh, 0.0, 1.0);
    vColour = mix(vec3(0.80, 1.00, 0.96), vColour, age * age);
  }
  vec4 mvPosition = modelViewMatrix * vec4(position, 1.0);
  gl_Position = projectionMatrix * mvPosition;
  gl_PointSize = pointSize(mvPosition) + (marked > 0.0 ? 1.5 : 0.0);
  #include <clipping_planes_vertex>
}
`;

const POINTS_FRAGMENT = /* glsl */ `
#include <clipping_planes_pars_fragment>
varying vec3 vColour;
void main() {
  ${ROUND}
  #include <clipping_planes_fragment>
  gl_FragColor = vec4(vColour, 1.0);
}
`;

// The pick pass writes, per pixel, the world position of what's drawn there and which point it
// is (index + 1; -1 for the walls) into a float target.
const PICK_POINTS_VERTEX = /* glsl */ `
#include <common>
#include <clipping_planes_pars_vertex>
attribute float intensity;
flat varying vec4 vPick;
${POINT_SIZE}
${KEEP}
void main() {
  ${HIDE}
  vec4 world = modelMatrix * vec4(position, 1.0);
  vPick = vec4(world.xyz, float(gl_VertexID + 1));
  vec4 mvPosition = viewMatrix * world;
  gl_Position = projectionMatrix * mvPosition;
  gl_PointSize = pointSize(mvPosition);
  #include <clipping_planes_vertex>
}
`;

const PICK_POINTS_FRAGMENT = /* glsl */ `
#include <clipping_planes_pars_fragment>
flat varying vec4 vPick;
void main() {
  ${ROUND}
  #include <clipping_planes_fragment>
  gl_FragColor = vPick;
}
`;

const PICK_WALLS_VERTEX = /* glsl */ `
#include <common>
#include <clipping_planes_pars_vertex>
varying vec3 vWorld;
void main() {
  vec4 world = modelMatrix * vec4(position, 1.0);
  vWorld = world.xyz;
  vec4 mvPosition = viewMatrix * world;
  gl_Position = projectionMatrix * mvPosition;
  #include <clipping_planes_vertex>
}
`;

const PICK_WALLS_FRAGMENT = /* glsl */ `
#include <clipping_planes_pars_fragment>
varying vec3 vWorld;
void main() {
  #include <clipping_planes_fragment>
  gl_FragColor = vec4(vWorld, -1.0);
}
`;

// The uniforms every material shares: one change recolours points and walls together.
export type SharedT = ReturnType<typeof sharedUniforms>;

export const MAX_POINT = 96; // device px: the biggest a point is drawn

export function sharedUniforms() {
	return {
		uMode: { value: 0 },
		uUp: { value: new THREE.Vector3(0, 0, 1) },
		uRange: { value: new THREE.Vector2(0, 1) },
		uFitMax: { value: 0.05 },
		tRamp: { value: rampTexture(RAMP) },
		tPalette: { value: paletteTexture() },
		uPaletteSize: { value: PALETTE.length },
		uSize: { value: 0.03 },
		uScale: { value: 500 },
		uOrtho: { value: 0 },
		uMaxSize: { value: MAX_POINT },
		uReveal: { value: 0 },
		uFresh: { value: 0 },
		uMarking: { value: false },
		uKeep: { value: new THREE.Vector2(0, 1) }
	};
}

export function disposeShared(u: SharedT) {
	u.tRamp.value.dispose();
	u.tPalette.value.dispose();
}

export function pointsMaterial(u: SharedT, planes: THREE.Plane[]) {
	return new THREE.ShaderMaterial({
		uniforms: { ...u },
		vertexShader: POINTS_VERTEX,
		fragmentShader: POINTS_FRAGMENT,
		clipping: true,
		clippingPlanes: planes
	});
}

export function pickPointsMaterial(u: SharedT, planes: THREE.Plane[]) {
	return new THREE.ShaderMaterial({
		uniforms: {
			uSize: u.uSize,
			uScale: u.uScale,
			uOrtho: u.uOrtho,
			uMaxSize: u.uMaxSize,
			uKeep: u.uKeep
		},
		vertexShader: PICK_POINTS_VERTEX,
		fragmentShader: PICK_POINTS_FRAGMENT,
		clipping: true,
		clippingPlanes: planes
	});
}

// Pushed back a little, so points on the walls show through in "Both"; the pick pass matches.
const WALL_OFFSET = { polygonOffset: true, polygonOffsetFactor: 1, polygonOffsetUnits: 1 };

export function pickWallsMaterial(planes: THREE.Plane[]) {
	return new THREE.ShaderMaterial({
		vertexShader: PICK_WALLS_VERTEX,
		fragmentShader: PICK_WALLS_FRAGMENT,
		side: THREE.DoubleSide,
		clipping: true,
		clippingPlanes: planes,
		...WALL_OFFSET
	});
}

// The walls are lit (Lambert) and coloured by the same code as the points.
export function wallsMaterial(u: SharedT, planes: THREE.Plane[]) {
	const material = new THREE.MeshLambertMaterial({
		side: THREE.DoubleSide,
		clippingPlanes: planes,
		...WALL_OFFSET
	});
	material.onBeforeCompile = (shader) => {
		Object.assign(shader.uniforms, u);
		shader.vertexShader = shader.vertexShader
			.replace(
				'#include <common>',
				`#include <common>
attribute float intensity;
attribute float source;
attribute float fit;
varying vec3 vColour;
${COLOUR}`
			)
			.replace(
				'#include <begin_vertex>',
				'#include <begin_vertex>\n\tvColour = colourOf(position, intensity, source, fit);'
			);
		shader.fragmentShader = shader.fragmentShader
			.replace('#include <common>', '#include <common>\nvarying vec3 vColour;')
			.replace(
				'vec4 diffuseColor = vec4( diffuse, opacity );',
				'vec4 diffuseColor = vec4( vColour, opacity );'
			);
	};
	material.customProgramCacheKey = () => 'cave-walls';
	return material;
}

function rampTexture(stops: number[][]) {
	const data = new Uint8Array(256 * 4);
	for (let i = 0; i < 256; i++) {
		const x = (i / 255) * (stops.length - 1);
		const j = Math.min(Math.floor(x), stops.length - 2);
		const f = x - j;
		for (let k = 0; k < 3; k++) {
			data[i * 4 + k] = Math.round(255 * (stops[j][k] * (1 - f) + stops[j + 1][k] * f));
		}
		data[i * 4 + 3] = 255;
	}
	const t = new THREE.DataTexture(data, 256, 1);
	t.magFilter = t.minFilter = THREE.LinearFilter;
	t.needsUpdate = true;
	return t;
}

function paletteTexture() {
	const data = new Uint8Array(PALETTE.length * 4);
	PALETTE.forEach((hex, i) => data.set([...hexRgb(hex), 255], i * 4));
	const t = new THREE.DataTexture(data, PALETTE.length, 1);
	t.needsUpdate = true;
	return t;
}
