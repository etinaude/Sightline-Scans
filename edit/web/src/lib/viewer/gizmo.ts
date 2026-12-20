// The axes in the corner of the view: which way the map's x, y and up point. Clicking an axis
// looks along it.
import * as THREE from 'three';
import { SANS } from '#lib/fonts.ts';

const AXES: { dir: [number, number, number]; colour: number; label: string }[] = [
	{ dir: [1, 0, 0], colour: 0xe5735f, label: 'x' },
	{ dir: [0, 1, 0], colour: 0x6fd08c, label: 'y' },
	{ dir: [0, 0, 1], colour: 0x5ab4f0, label: 'z' }
];

export class Gizmo {
	readonly size = 96; // CSS px
	readonly margin = 12;
	private readonly scene = new THREE.Scene();
	private readonly camera = new THREE.OrthographicCamera(-1.6, 1.6, 1.6, -1.6, 0.1, 10);
	private readonly axes = new THREE.Group();
	private readonly labels: THREE.Sprite[] = [];
	private readonly raycaster = new THREE.Raycaster();
	private levelled: boolean | null = null;

	constructor() {
		const stick = new THREE.CylinderGeometry(0.045, 0.045, 1, 8).translate(0, 0.5, 0);
		for (const a of AXES) {
			const dir = new THREE.Vector3(...a.dir);
			const material = new THREE.MeshBasicMaterial({ color: a.colour });
			const line = new THREE.Mesh(stick, material);
			line.quaternion.setFromUnitVectors(new THREE.Vector3(0, 1, 0), dir);
			const label = new THREE.Sprite(new THREE.SpriteMaterial({ depthTest: false }));
			label.position.copy(dir).multiplyScalar(1.3);
			label.scale.setScalar(0.62);
			label.userData.dir = dir;
			label.userData.colour = a.colour;
			label.userData.text = a.label;
			this.setLabel(label, a.label);
			this.axes.add(line, label);
			this.labels.push(label);
		}
		this.scene.add(this.axes);
	}

	// The map's axes as the view shows them; the vertical one is "Up" once levelled.
	setFrame(rotation: THREE.Quaternion, levelled: boolean) {
		this.axes.quaternion.copy(rotation);
		if (levelled !== this.levelled) this.setLabel(this.labels[2], levelled ? 'Up' : 'z');
		this.levelled = levelled;
	}

	render(renderer: THREE.WebGLRenderer, view: THREE.Camera, width: number) {
		this.camera.position.set(0, 0, 4).applyQuaternion(view.quaternion);
		this.camera.quaternion.copy(view.quaternion);
		const x = width - this.size - this.margin;
		renderer.setScissorTest(true);
		renderer.setViewport(x, this.margin, this.size, this.size);
		renderer.setScissor(x, this.margin, this.size, this.size);
		renderer.autoClear = false;
		renderer.clearDepth();
		renderer.render(this.scene, this.camera);
		renderer.autoClear = true;
		renderer.setScissorTest(false);
	}

	// Its square's top left in a canvas of that size (CSS px): it sits in the bottom right corner.
	private corner(width: number, height: number) {
		return { left: width - this.size - this.margin, top: height - this.size - this.margin };
	}

	contains(x: number, y: number, width: number, height: number) {
		const { left, top } = this.corner(width, height);
		return x >= left && y >= top && x <= left + this.size && y <= top + this.size;
	}

	// The world direction of the axis label at (x, y) (CSS px in the canvas), if any.
	hit(x: number, y: number, width: number, height: number) {
		if (!this.contains(x, y, width, height)) return null;
		const { left, top } = this.corner(width, height);
		const ndc = new THREE.Vector2(
			((x - left) / this.size) * 2 - 1,
			-((y - top) / this.size) * 2 + 1
		);
		this.raycaster.setFromCamera(ndc, this.camera);
		const hit = this.raycaster.intersectObjects(this.labels, false)[0];
		if (!hit) return null;
		return (hit.object.userData.dir as THREE.Vector3).clone().applyQuaternion(this.axes.quaternion);
	}

	dispose() {
		this.scene.traverse((o) => {
			if (o instanceof THREE.Mesh) o.material.dispose();
			if (o instanceof THREE.Sprite) {
				o.material.map?.dispose();
				o.material.dispose();
			}
		});
		// The three sticks share one geometry.
		(this.axes.children[0] as THREE.Mesh).geometry.dispose();
	}

	private setLabel(sprite: THREE.Sprite, text: string) {
		const c = document.createElement('canvas');
		c.width = c.height = 64;
		const g = c.getContext('2d')!;
		g.fillStyle = '#' + (sprite.userData.colour as number).toString(16).padStart(6, '0');
		g.beginPath();
		g.arc(32, 32, 30, 0, 2 * Math.PI);
		g.fill();
		g.fillStyle = '#0d1014';
		g.font = `bold ${text.length > 1 ? 24 : 34}px ${SANS}`;
		g.textAlign = 'center';
		g.textBaseline = 'middle';
		g.fillText(text, 32, 34);
		sprite.material.map?.dispose();
		sprite.material.map = new THREE.CanvasTexture(c);
		sprite.material.needsUpdate = true;
	}
}
