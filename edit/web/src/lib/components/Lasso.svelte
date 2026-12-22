<script lang="ts">
	// Drawing round an area of the view to delete (cleanup.svelte.ts). Alt takes away from it.
	import { cleanup } from '#lib/cleanup.svelte.ts';

	let { canvas }: { canvas: HTMLCanvasElement } = $props();

	const STEP = 3; // CSS px between the outline's points, at least

	let line = $state.raw<[number, number][]>([]);
	let taking = $state(false);
	let pointer: number | null = null;

	const d = $derived(line.length > 1 ? `M${line.map((p) => p.join(' ')).join('L')}Z` : '');

	$effect(() => {
		const down = (e: PointerEvent) => {
			if (e.button !== 0 || pointer !== null || cleanup.busy) return;
			pointer = e.pointerId;
			canvas.setPointerCapture(pointer);
			taking = cleanup.taking !== e.altKey; // Alt is for the other of the two
			line = [[e.clientX, e.clientY]];
		};
		const move = (e: PointerEvent) => {
			if (e.pointerId !== pointer) return;
			const [x, y] = line[line.length - 1];
			if (Math.hypot(e.clientX - x, e.clientY - y) >= STEP)
				line = [...line, [e.clientX, e.clientY]];
		};
		const up = (e: PointerEvent) => {
			if (e.pointerId !== pointer) return;
			const drawn = line;
			pointer = null;
			line = [];
			if (e.type === 'pointerup') cleanup.draw(drawn, taking);
		};
		canvas.addEventListener('pointerdown', down);
		canvas.addEventListener('pointermove', move);
		canvas.addEventListener('pointerup', up);
		canvas.addEventListener('pointercancel', up);
		return () => {
			canvas.removeEventListener('pointerdown', down);
			canvas.removeEventListener('pointermove', move);
			canvas.removeEventListener('pointerup', up);
			canvas.removeEventListener('pointercancel', up);
		};
	});
</script>

<svg class:taking aria-hidden="true"><path {d} /></svg>

<style lang="scss">
	@use 'variables' as *;

	svg {
		position: fixed;
		inset: 0;
		width: 100%;
		height: 100%;
		pointer-events: none;
		z-index: 7;
	}

	path {
		fill: rgba($removed, 0.14);
		stroke: $removed;
		stroke-width: 2;
		stroke-linejoin: round;
	}

	.taking path {
		fill: rgba(#fff, 0.1);
		stroke: #fff;
		stroke-dasharray: 5 4;
	}
</style>
