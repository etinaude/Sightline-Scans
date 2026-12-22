// Eye-dome lighting: darkens each point by how much nearer its neighbours on screen are, which
// brings out the shape of walls and edges without needing normals. Works for perspective and
// orthographic (plan and elevation) cameras.
import * as THREE from 'three';
import { FullScreenQuad } from 'three/addons/postprocessing/Pass.js';

const VERTEX = `
varying vec2 vUv;
void main() {
  vUv = uv;
  gl_Position = vec4(position.xy, 0.0, 1.0);
}`;

const FRAGMENT = `
#include <packing>
uniform sampler2D tColor;
uniform sampler2D tDepth;
uniform vec2 uSize;
uniform float cameraNear;
uniform float cameraFar;
uniform float uOrtho;
varying vec2 vUv;

float logDepth(vec2 uv) {
  float d = texture2D(tDepth, uv).x;
  if (d >= 1.0) return 0.0;
  float z = uOrtho > 0.5 ? orthographicDepthToViewZ(d, cameraNear, cameraFar)
                         : perspectiveDepthToViewZ(d, cameraNear, cameraFar);
  return log2(-z);
}

float response(float depth, vec2 offset) {
  float n = logDepth(vUv + offset / uSize);
  return n == 0.0 ? 0.0 : max(0.0, depth - n);
}

void main() {
  vec4 color = texture2D(tColor, vUv);
  // The map's depth, passed on for what's drawn over it (the scanner's path).
  gl_FragDepth = texture2D(tDepth, vUv).x;
  float depth = logDepth(vUv);
  if (depth == 0.0) {
    gl_FragColor = color;
    return;
  }
  float r = 1.4;
  float sum = response(depth, vec2(r, 0.0)) + response(depth, vec2(-r, 0.0))
            + response(depth, vec2(0.0, r)) + response(depth, vec2(0.0, -r))
            + response(depth, vec2(0.7 * r, 0.7 * r)) + response(depth, vec2(-0.7 * r, 0.7 * r))
            + response(depth, vec2(0.7 * r, -0.7 * r)) + response(depth, vec2(-0.7 * r, -0.7 * r));
  float shade = exp(-sum / 8.0 * 300.0);
  gl_FragColor = vec4(color.rgb * shade, 1.0);
}`;

// Draws a scene to the canvas with the lighting: first into its own target, whose picture and depth
// the shader then works from.
export class Edl {
	private readonly target = new THREE.WebGLRenderTarget(1, 1, {
		depthTexture: new THREE.DepthTexture(1, 1)
	});
	private readonly material = new THREE.ShaderMaterial({
		uniforms: {
			tColor: { value: this.target.texture },
			tDepth: { value: this.target.depthTexture },
			uSize: { value: new THREE.Vector2(1, 1) },
			cameraNear: { value: 0 },
			cameraFar: { value: 0 },
			uOrtho: { value: 0 }
		},
		vertexShader: VERTEX,
		fragmentShader: FRAGMENT,
		// It passes the scene's depth on, so what's drawn after it is hidden behind walls.
		depthTest: true,
		depthFunc: THREE.AlwaysDepth,
		depthWrite: true
	});
	private readonly quad = new FullScreenQuad(this.material);

	// size: the drawing buffer's, in device pixels.
	resize(size: THREE.Vector2) {
		this.target.setSize(size.x, size.y);
		this.material.uniforms.uSize.value.copy(size);
	}

	render(
		renderer: THREE.WebGLRenderer,
		scene: THREE.Scene,
		camera: THREE.PerspectiveCamera | THREE.OrthographicCamera
	) {
		renderer.setRenderTarget(this.target);
		renderer.render(scene, camera);
		renderer.setRenderTarget(null);
		const u = this.material.uniforms;
		u.uOrtho.value = camera instanceof THREE.OrthographicCamera ? 1 : 0;
		u.cameraNear.value = camera.near;
		u.cameraFar.value = camera.far;
		this.quad.render(renderer);
	}

	dispose() {
		this.target.dispose();
		this.material.dispose();
		this.quad.dispose();
	}
}
