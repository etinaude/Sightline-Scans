<script lang="ts">
	// The bar down the right of the view, like a slicer's layer slider: its handles hide what's
	// above and below them, by height, or by intensity while the map is coloured by intensity. It
	// changes only what's drawn, not the scan.
	import { RAMP } from '#lib/viewer/colours.ts';
	import { view } from '#lib/view.svelte.ts';

	type HandleT = 'above' | 'below';
	type CutsT = { above: number | null; below: number | null };

	// Heights in metres; intensities 0-1. step: what a drag snaps to; gap: the least slice left
	// between the handles; key, page: what an arrow key and Page Up/Down move a handle.
	const HEIGHT = { step: 0.05, gap: 0.1, key: 0.1, page: 1 };
	const INTENSITY = { step: 0.01, gap: 0.02, key: 0.01, page: 0.1 };

	let track = $state<HTMLDivElement>();
	let hover = $state<number | null>(null); // the height under the pointer
	let drag = $state<{ what: HandleT | 'both'; from: number; above: number; below: number } | null>(
		null
	);
	let menu = $state<{ x: number; y: number; h: number } | null>(null);
	let menuEl = $state<HTMLDivElement>();

	let byIntensity = $derived(view.mode === 'intensity');
	let scale = $derived(byIntensity ? INTENSITY : HEIGHT);
	let lo = $derived(byIntensity ? 0 : view.extent[0]);
	let hi = $derived(byIntensity ? 1 : Math.max(view.extent[1], view.extent[0] + 0.5));
	let cuts = $derived<CutsT>(byIntensity ? view.intensityCuts : view.cuts);
	let top = $derived(cuts.above ?? hi);
	let bottom = $derived(cuts.below ?? lo);
	let cut = $derived(cuts.above !== null || cuts.below !== null);

	let fmt = $derived((h: number) =>
		byIntensity ? `${Math.round(h * 100)}%` : `${h.toFixed(1)} m`
	);
	let snap = $derived((h: number) => Math.round(h / scale.step) * scale.step);
	// Percent down the bar for height h.
	const pct = (h: number) => ((hi - h) / (hi - lo)) * 100;
	const clamp = (h: number) => Math.min(hi, Math.max(lo, h));

	function heightAt(clientY: number) {
		const r = track!.getBoundingClientRect();
		return clamp(hi - ((clientY - r.top) / r.height) * (hi - lo));
	}

	// The colours: intensity's grey; the height colours, stretched over the part of the bar their
	// range covers.
	let gradient = $derived.by(() => {
		if (byIntensity) return 'linear-gradient(to top, rgb(35,35,43), rgb(255,255,250))';
		if (view.mode !== 'height') return null;
		const [a, b] = view.heights;
		const stops = RAMP.map((c, i) => {
			const h = a + ((b - a) * i) / (RAMP.length - 1);
			return `rgb(${c.map((v) => Math.round(v * 255)).join(',')}) ${(100 - pct(h)).toFixed(1)}%`;
		});
		return `linear-gradient(to top, ${stops.join(', ')})`;
	});

	function setCuts(c: CutsT) {
		if (byIntensity) view.setIntensityCuts(c);
		else view.setCuts({ ...view.cuts, ...c });
	}

	// A cut at the very end of the bar is no cut.
	function set(what: HandleT, h: number | null) {
		let above = cuts.above;
		let below = cuts.below;
		if (what === 'above')
			above = h === null || h >= hi ? null : Math.max(h, (below ?? lo) + scale.gap);
		else below = h === null || h <= lo ? null : Math.min(h, (above ?? hi) - scale.gap);
		setCuts({ above, below });
	}

	function grab(e: PointerEvent, what: HandleT | 'both') {
		if (e.button !== 0) return;
		e.preventDefault();
		e.stopPropagation();
		(e.currentTarget as Element).setPointerCapture(e.pointerId);
		drag = { what, from: heightAt(e.clientY), above: top, below: bottom };
	}

	function move(e: PointerEvent) {
		hover = heightAt(e.clientY);
		if (!drag) return;
		const h = snap(hover);
		if (drag.what === 'both') {
			// Slide the slice, keeping its thickness, without running off either end.
			const d = Math.min(hi - drag.above, Math.max(lo - drag.below, h - snap(drag.from)));
			setCuts({
				above: cuts.above === null ? null : drag.above + d,
				below: cuts.below === null ? null : drag.below + d
			});
		} else {
			set(drag.what, h);
		}
	}

	// A click on the bar (not a handle) moves the nearer handle there, as slicers do.
	function press(e: PointerEvent) {
		if (e.button !== 0) return;
		const h = heightAt(e.clientY);
		if (cut && h < top && h > bottom) return grab(e, 'both');
		const what: HandleT = Math.abs(h - top) <= Math.abs(h - bottom) ? 'above' : 'below';
		set(what, snap(h));
		grab(e, what);
	}

	function key(e: KeyboardEvent, what: HandleT) {
		const step = e.shiftKey ? scale.page : scale.key;
		const now = what === 'above' ? top : bottom;
		const moves: Record<string, number | null> = {
			ArrowUp: now + step,
			ArrowRight: now + step,
			ArrowDown: now - step,
			ArrowLeft: now - step,
			PageUp: now + scale.page,
			PageDown: now - scale.page,
			Home: null,
			End: null
		};
		if (!(e.key in moves)) return;
		e.preventDefault();
		e.stopPropagation();
		set(what, moves[e.key] === null ? null : clamp(moves[e.key]!));
	}

	function openMenu(e: MouseEvent) {
		e.preventDefault();
		menu = { x: e.clientX, y: e.clientY, h: snap(heightAt(e.clientY)) };
		queueMicrotask(() => menuEl?.querySelector('button')?.focus());
	}

	function choose(run: () => void) {
		run();
		menu = null;
	}

	function menuKey(e: KeyboardEvent) {
		if (e.key === 'Escape') {
			e.stopPropagation();
			menu = null;
			return;
		}
		if (e.key !== 'ArrowDown' && e.key !== 'ArrowUp') return;
		e.preventDefault();
		const items = [...(menuEl?.querySelectorAll<HTMLButtonElement>('button:not(:disabled)') ?? [])];
		const i = items.indexOf(document.activeElement as HTMLButtonElement);
		items[(i + (e.key === 'ArrowDown' ? 1 : items.length - 1)) % items.length]?.focus();
	}
</script>

<svelte:window
	onpointerdown={(e) => {
		if (menu && !menuEl?.contains(e.target as Node)) menu = null;
	}}
/>

<div
	class="bar"
	class:dragging={drag !== null}
	role="group"
	aria-label="{byIntensity
		? 'Intensity'
		: 'Heights'}: drag the handles to hide above or below, right-click to cut"
	onpointermove={move}
	onpointerleave={() => drag || (hover = null)}
	onpointerup={() => (drag = null)}
	onpointercancel={() => (drag = null)}
	oncontextmenu={openMenu}
>
	<span class="end top-end" class:faded={cuts.above !== null}>{fmt(hi)}</span>
	<div
		class="track"
		bind:this={track}
		style:background={gradient}
		onpointerdown={press}
		role="presentation"
		title="Drag a handle to hide above or below · right-click to cut here"
	>
		{#if cuts.above !== null}<div class="shade" style:top="0" style:height="{pct(top)}%"></div>{/if}
		{#if cuts.below !== null}
			<div class="shade" style:top="{pct(bottom)}%" style:bottom="0"></div>
		{/if}
		{#if hover !== null && !drag && !menu}
			<div class="tick" style:top="{pct(hover)}%"><span>{fmt(hover)}</span></div>
		{/if}
		{#each [['above', top, 'Hide above'], ['below', bottom, 'Hide below']] as const as [what, h, label] (what)}
			<div
				class="handle {what}"
				class:on={cuts[what] !== null}
				style:top="{pct(h)}%"
				role="slider"
				tabindex="0"
				aria-label={label}
				aria-orientation="vertical"
				aria-valuemin={lo}
				aria-valuemax={hi}
				aria-valuenow={h}
				aria-valuetext={cuts[what] === null ? 'Not cut' : fmt(h)}
				title="{label}: drag, or use the arrow keys (Home clears)"
				onpointerdown={(e) => grab(e, what)}
				onkeydown={(e) => key(e, what)}
			>
				{#if cuts[what] !== null}<span class="value">{fmt(h)}</span>{/if}
			</div>
		{/each}
	</div>
	<span class="end bottom-end" class:faded={cuts.below !== null}>{fmt(lo)}</span>
	{#if !byIntensity && !view.frame?.levelled}
		<span class="tilt" title="Not levelled: heights follow the map's tilt">not level</span>
	{/if}
</div>

{#if menu}
	<div
		class="menu"
		role="menu"
		tabindex="-1"
		bind:this={menuEl}
		style:left="{menu.x}px"
		style:top="{menu.y}px"
		onkeydown={menuKey}
	>
		<p>{fmt(menu.h)}</p>
		<button role="menuitem" onclick={() => choose(() => set('above', menu!.h))}>Cut above</button>
		<button role="menuitem" onclick={() => choose(() => set('below', menu!.h))}>Cut below</button>
		{#if !byIntensity}
			<button role="menuitem" onclick={() => choose(() => view.sliceAt(menu!.h))}>
				Slice here <span>50 cm</span>
			</button>
		{/if}
		<hr />
		<button
			role="menuitem"
			disabled={!cut}
			onclick={() => choose(() => setCuts({ above: null, below: null }))}
		>
			Show all
		</button>
	</div>
{/if}

<style lang="scss">
	@use 'variables' as *;
	@use 'mixins' as *;

	.bar {
		position: fixed;
		right: 27px; // centred under the avatar
		top: 64px;
		bottom: 150px;
		width: 22px;
		z-index: 8;
		display: flex;
		flex-direction: column;
		align-items: center;
		gap: 6px;
		user-select: none;
		touch-action: none;

		// Under the top row (back button, chips), and above the timeline.
		// Its labels are wider than it: room for them on the right.
		@include phone {
			right: 22px;
			top: calc(76px + env(safe-area-inset-top));
			bottom: calc(var(--peek) + 96px);
		}
	}

	.end {
		font-size: 11.5px;
		color: $muted;
		font-variant-numeric: tabular-nums;
		white-space: nowrap;
		text-shadow: 0 0 3px $bg;

		&.faded {
			opacity: 0.45;
		}
	}

	.tilt {
		position: absolute;
		bottom: -20px;
		font-size: 11px;
		color: $warn;
		white-space: nowrap;
		cursor: help;
	}

	.track {
		position: relative;
		flex: 1;
		width: 8px;
		border-radius: 4px;
		background: linear-gradient(to top, #3d4654, #6b7686);
		box-shadow: 0 0 0 1px rgba(0, 0, 0, 0.6);
		cursor: pointer;

		&::before {
			// A wider target than the visible track.
			content: '';
			position: absolute;
			inset: -6px -10px;
		}
	}

	.shade {
		position: absolute;
		left: -1px;
		right: -1px;
		background: repeating-linear-gradient(
			-45deg,
			rgba(13, 16, 20, 0.92) 0 2px,
			rgba(13, 16, 20, 0.7) 2px 4px
		);
		border-radius: 4px;
		pointer-events: none;
	}

	.tick {
		position: absolute;
		left: -5px;
		right: -5px;
		height: 0;
		border-top: 2px solid #fff;
		pointer-events: none;

		span {
			position: absolute;
			right: calc(100% + 8px);
			top: -10px;
		}
	}

	.tick span,
	.value {
		font-size: 12px;
		font-variant-numeric: tabular-nums;
		white-space: nowrap;
		background: $panel-solid;
		border: 1px solid $line;
		border-radius: 4px;
		padding: 1px 6px;
		line-height: 16px;
	}

	.handle {
		position: absolute;
		left: 50%;
		width: 22px;
		height: 10px;
		margin: -5px 0 0 -11px;
		border-radius: 5px;
		background: $button-l;
		border: 2px solid $muted;
		cursor: ns-resize;
		z-index: 1;

		&.on {
			background: $accent;
			border-color: #fff;
		}

		// A finger-sized target around the slim handle.
		&::before {
			content: '';
			position: absolute;
			inset: -14px -12px;
		}

		&:focus-visible {
			outline: 2px solid $accent;
			outline-offset: 2px;
		}

		.value {
			position: absolute;
			right: calc(100% + 8px);
			top: -8px;
			border-color: $accent;
		}
	}

	.dragging,
	.dragging .track {
		cursor: ns-resize;
	}

	.menu {
		position: fixed;
		z-index: 40;
		transform: translate(-100%, -8px);
		margin-left: -8px;
		min-width: 170px;
		@include popup-menu;

		p {
			margin: 2px 8px 4px;
			font-size: 12px;
			color: $muted;
			font-variant-numeric: tabular-nums;
		}

		button {
			@include menu-item;
			display: flex;
			justify-content: space-between;
			padding: 6px 8px;

			span {
				color: $muted;
			}

			&:hover:not(:disabled),
			&:focus-visible {
				background: $button-l;
				outline: none;
			}

			&:disabled {
				color: $muted;
				opacity: 0.6;
			}
		}

		hr {
			border: 0;
			border-top: 1px solid $line;
			margin: 4px 2px;
		}
	}
</style>
