<script lang="ts">
	// The 3D view and everything drawn over it. Its keys work on every page with a map.
	import { onMount, untrack, type Snippet } from 'svelte';
	import CleanupBar from '#lib/components/CleanupBar.svelte';
	import Lasso from '#lib/components/Lasso.svelte';
	import Overlay from '#lib/components/Overlay.svelte';
	import PhotoViewer from '#lib/components/PhotoViewer.svelte';
	import RangeBar from '#lib/components/RangeBar.svelte';
	import Timeline from '#lib/components/Timeline.svelte';
	import { cleanup } from '#lib/cleanup.svelte.ts';
	import { BINDINGS, KEYS, typing, type KeyIdT } from '#lib/keys.ts';
	import { EDITOR } from '#lib/mode.ts';
	import { phone } from '#lib/phone.svelte.ts';
	import { HINTS, tools } from '#lib/tools.svelte.ts';
	import { view } from '#lib/view.svelte.ts';
	import { formatLength } from '#lib/viewer/coords.ts';
	import { niceLength } from '#lib/viewer/scale.ts';
	import { fitCm, NO_FIT } from '#lib/viewer/shaders.ts';

	let {
		inset,
		onerror,
		ontogglepanel,
		children
	}: {
		inset: number; // CSS px of the window the panel covers, on the left
		onerror: (title: string, text: string) => void;
		ontogglepanel: () => void;
		children?: Snippet; // shown until there's a map
	} = $props();

	let canvas = $state.raw<HTMLCanvasElement>();
	let help = $state(false);
	const EDITING: string[] = ['level', 'ghosts', 'area', 'delete', 'undo']; // keys for an edit only

	onMount(() => {
		view.attach(canvas!, onerror);
		return () => view.detach();
	});

	// The picture is centred in the part of the window the panel doesn't cover.
	$effect(() => view.setLeftInset(inset));
	// A phone has no room for the axes beside the side bar, and Plan and Elevation do their job.
	$effect(() => view.setGizmo(!phone.on));
	// A phone has no keys to fly with: a finger held still on the map moves forward instead.
	$effect(() => view.setHoldToMove(phone.on));

	// Out of the Edit tab, nothing stays marked to delete.
	$effect(() => {
		if (!tools.canEdit) untrack(() => cleanup.clear());
	});

	// What a tool wants tapped, on a phone: the keys in HINTS aren't there.
	const TAP: Partial<Record<keyof typeof HINTS, string>> = {
		measure: 'Tap points',
		section: 'Tap the passage'
	};

	// What's hidden that the side bar isn't showing: it shows heights, or intensity when the map
	// is coloured by intensity.
	let chips = $derived.by(() => {
		const c = view.cuts;
		const i = view.intensityCuts;
		const byIntensity = view.mode === 'intensity';
		const out: { text: string; clear: () => void }[] = [];
		if (byIntensity && (c.above !== null || c.below !== null)) {
			out.push({
				text: 'Heights cut',
				clear: () => view.setCuts({ ...c, above: null, below: null })
			});
		}
		if (!byIntensity && (i.above !== null || i.below !== null)) {
			out.push({
				text: 'Intensity filtered',
				clear: () => view.setIntensityCuts({ above: null, below: null })
			});
		}
		if (c.section) {
			out.push({
				text: `Cross-section, ${formatLength(c.section.thickness)} thick`,
				clear: () => view.setCuts({ ...c, section: null })
			});
		}
		return out;
	});

	let readout = $derived.by(() => {
		const h = view.hover;
		const f = view.frame;
		if (!h || !f) return null;
		const p = f.levelled ? f.levelledOf(h.map) : h.map;
		const height = f.height(h.map);
		const labels = view.header?.labels ?? [];
		const fit = h.fit === null || h.fit === NO_FIT ? null : fitCm(h.fit);
		return {
			xyz: p.map((v) => v.toFixed(2)),
			frame: f.levelled ? 'levelled' : 'map frame, not levelled',
			height:
				height < 0
					? `${(-height).toFixed(2)} m below the start`
					: `${height.toFixed(2)} m above the start`,
			// Which scan and how well they agree go with the editor's Scan and Fit colours.
			scan: EDITOR && h.source !== null && labels.length > 1 ? labels[h.source] : null,
			intensity:
				h.intensity !== null && view.header?.intensity ? `${Math.round(h.intensity * 100)}%` : null,
			fit: !EDITOR
				? null
				: fit !== null
					? `Scans disagree by ${fit.toFixed(1)} cm`
					: h.fit === NO_FIT && view.header?.fit
						? 'Only one scan saw this: not checked'
						: null,
			wall: h.index === null
		};
	});
	// The pointer going onto the readout leaves the map, which clears view.hover: it keeps what it
	// showed, so its coordinates can be copied. Caught in the capture phase, before the viewer's
	// own pointerleave clears the hover.
	let readoutBox = $state.raw<HTMLElement>();
	let pinned = $state.raw<typeof readout>(null);
	let shown = $derived(readout ?? pinned);
	function leaveMap(e: PointerEvent) {
		if (readoutBox?.contains(e.relatedTarget as Node | null)) pinned = readout;
	}

	let bar = $derived(view.scale ? niceLength(view.scale, 120) : null);
	let hint = $derived.by(() => {
		const text = HINTS[tools.tool];
		return text && tools.tool === 'level' ? `${tools.levelPoints.length} of 3 · ${text}` : text;
	});

	// A marker's photos, while open, take only ← → and Esc.
	function keydown(e: KeyboardEvent) {
		if (tools.showing) {
			if (e.key === 'Escape') tools.escape();
			else if (e.key === 'ArrowLeft' || e.key === 'ArrowRight')
				tools.stepPhoto(e.key === 'ArrowLeft' ? -1 : 1);
			else return;
			e.preventDefault();
			return;
		}
		if (e.key === 'z' && (e.ctrlKey || e.metaKey) && !e.shiftKey && !typing(e)) {
			if (tools.canEdit) {
				e.preventDefault();
				cleanup.undo();
			}
			return;
		}
		if (view.flying || e.ctrlKey || e.metaKey || e.altKey || typing(e)) return;
		// Enter or Space on a button or link presses it, rather than finishing a measurement or
		// playing the scan.
		if (
			(e.key === 'Enter' || e.key === ' ') &&
			(e.target as Element | null)?.closest?.('button, a[href], summary, [role="button"]')
		)
			return;
		if (e.key === '[' || e.key === ']') {
			const steps = e.key === ']' ? 1 : -1;
			if (view.cuts.section) view.moveSection(steps);
			else view.moveSlice(steps);
			return;
		}
		const id = BINDINGS[e.key.toLowerCase()];
		if (!id) return;
		const map = view.header !== null;
		const actions: Partial<Record<KeyIdT, () => void>> = {
			help: () => (help = !help),
			panel: ontogglepanel,
			escape: () =>
				help
					? (help = false)
					: cleanup.escape() ||
						(view.following && tools.tool === 'none' ? view.follow(false) : tools.escape()),
			...(map && {
				reset: () => view.resetView(),
				fly: () => view.startFlying(),
				play: () => (view.playing ? view.pause() : view.play()),
				ride: () => view.follow(!view.following),
				'3d': () => view.setProjection('3d'),
				plan: () => view.setProjection('plan'),
				elevation: () => view.setProjection('elevation'),
				measure: () => tools.use('measure'),
				section: () => tools.use('section'),
				marker: () => tools.use('marker'),
				level: () => tools.use('level'),
				ghosts: () => cleanup.find('ghosts'),
				area: () => cleanup.area(),
				delete: () => cleanup.delete(),
				finish: () => tools.finish(),
				back: () => tools.back()
			})
		};
		const run = actions[id];
		if (!run) return;
		e.preventDefault();
		run();
	}
</script>

<svelte:window onkeydown={keydown} />

<canvas
	bind:this={canvas}
	onpointerleavecapture={leaveMap}
	class:lasso={tools.tool === 'area'}
	style:cursor={tools.tool === 'none' || tools.tool === 'area' ? null : 'crosshair'}
></canvas>

{#if !view.header}{@render children?.()}{/if}

{#if view.header}
	<Overlay />
	<PhotoViewer />
	<RangeBar />
	<Timeline {inset} />
	{#if tools.canEdit}
		<CleanupBar {inset} />
		{#if tools.tool === 'area' && canvas}<Lasso {canvas} />{/if}
	{/if}
	<div class="top" style:left="{phone.on ? 64 : inset}px">
		{#each chips as chip (chip.text)}
			<span class="chip">
				{chip.text}
				<button class="small" aria-label="Show it again" title="Show it again" onclick={chip.clear}>
					×
				</button>
			</span>
		{/each}
		{#if tools.note}<span class="note" role="status">{tools.note}</span>{/if}
	</div>

	<!-- Within the thumb's reach, over the timeline. -->
	{#if phone.on && tools.tool !== 'none'}
		<div class="toolbar">
			<span role="status">{TAP[tools.tool as keyof typeof TAP] ?? HINTS[tools.tool]}</span>
			{#if tools.tool === 'measure' && tools.drawing}
				<button onclick={() => tools.back()}>Undo</button>
			{/if}
			<button class="primary" onclick={() => tools.use('none')}>Done</button>
		</div>
	{/if}

	<!-- A phone has no pointer hovering over the map. -->
	{#if shown && !phone.on}
		<div
			class="readout"
			role="presentation"
			style:left="{inset + 12}px"
			bind:this={readoutBox}
			onpointerleave={() => (pinned = null)}
		>
			<button
				class="xyz"
				title="Copy the coordinates"
				onclick={() => tools.copy(shown.xyz.join(', '))}
			>
				{shown.xyz.join('  ')}
			</button>
			<span class="muted">{shown.frame}{shown.wall ? ', on the walls' : ''}</span>
			<span>{shown.height}</span>
			{#if shown.scan}<span>Scan: {shown.scan}</span>{/if}
			{#if shown.intensity}<span>Intensity {shown.intensity}</span>{/if}
			{#if shown.fit}<span>{shown.fit}</span>{/if}
		</div>
	{/if}

	{#if bar}
		<div class="scale" aria-label="Scale">
			<span>{bar.metres} m</span>
			<div style:width="{bar.px}px"></div>
		</div>
	{/if}
{/if}

{#if view.flying}
	<div class="hint">
		Mouse to look · W A S D to move · E / Q up and down · Shift faster · scroll changes speed · Esc
		stops
	</div>
{:else if hint && !phone.on}
	<div class="hint" style:margin-left="{inset / 2}px">{hint}</div>
{:else if view.following && !phone.on}
	<div class="hint" style:margin-left="{inset / 2}px">
		Scanner’s view · drag to look around · scroll zooms · Esc goes back
	</div>
{/if}

{#if help}
	<div class="help-back" role="presentation" onclick={() => (help = false)}></div>
	<div class="help" role="dialog" aria-label="Keys">
		<h2>Keys</h2>
		<dl>
			{#each Object.entries(KEYS) as [id, k] (id)}
				{#if (id !== 'marker' || tools.canMark) && (id !== 'ride' || view.route) && (!EDITING.includes(id) || tools.canEdit)}
					<dt><kbd>{k.keys}</kbd></dt>
					<dd>{k.what}</dd>
				{/if}
			{/each}
			<dt><kbd>Drag</kbd></dt>
			<dd>Turn · right-drag or Shift-drag pans · scroll zooms</dd>
			<dt><kbd>Double-click</kbd></dt>
			<dd>Orbit around that point</dd>
			<dt><kbd>Side bar</kbd></dt>
			<dd>
				Drag a handle to hide above or below · right-click to cut there · by intensity when coloured
				by it
			</dd>
			<dt><kbd>Timeline</kbd></dt>
			<dd>
				Click or drag to go to a moment of the scan{tools.canEdit
					? ' · drag an end in to cut it off'
					: ''}
			</dd>
			{#if tools.canEdit}
				<dt><kbd>Area</kbd></dt>
				<dd>Drag to draw · Alt takes away · right-drag turns</dd>
			{/if}
		</dl>
	</div>
{/if}

<style lang="scss">
	@use 'variables' as *;
	@use 'mixins' as *;

	canvas {
		position: fixed;
		inset: 0;
		width: 100%;
		height: 100%;
		display: block;
		outline: none;
		// A held finger moves the camera: no callout or text selection on iPhones.
		-webkit-touch-callout: none;
		user-select: none;

		// A loop with its tail at the spot it draws from.
		&.lasso {
			cursor:
				url("data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' width='28' height='28' fill='none' stroke-linecap='round'%3E%3Cg stroke='%23000' stroke-width='4'%3E%3Cellipse cx='16' cy='9' rx='9' ry='5.5'/%3E%3Cpath d='M9 13c-3 2 1 4-1 6s-4 2-6 7'/%3E%3C/g%3E%3Cg stroke='%23fff' stroke-width='2'%3E%3Cellipse cx='16' cy='9' rx='9' ry='5.5'/%3E%3Cpath d='M9 13c-3 2 1 4-1 6s-4 2-6 7'/%3E%3C/g%3E%3C/svg%3E")
					2 26,
				crosshair;
		}
	}

	.top {
		position: fixed;
		top: 12px;
		right: 0;
		display: flex;
		justify-content: center;
		flex-wrap: wrap;
		gap: 8px;
		pointer-events: none;
		z-index: 8;

		// Clear of the back button on the left and the side bar on the right.
		@include phone {
			top: calc(16px + env(safe-area-inset-top));
			right: 56px;
		}
	}

	.chip,
	.note {
		pointer-events: auto;
		background: $panel;
		border: 1px solid $line;
		border-radius: 999px;
		padding: 4px 6px 4px 12px;
		display: flex;
		align-items: center;
		gap: 4px;
		font-size: 13px;
	}

	.chip {
		border-color: $warn;
	}

	.toolbar {
		position: fixed;
		left: 16px;
		right: 16px;
		bottom: calc(var(--peek) + 12px);
		z-index: 9;
		display: flex;
		align-items: center;
		gap: 8px;
		padding: 4px 4px 4px 14px;
		background: $panel-solid;
		border: 1px solid $accent;
		border-radius: 999px;
		box-shadow: 0 2px 10px rgba(0, 0, 0, 0.45);
		font-size: 15px;

		span {
			flex: 1;
			white-space: nowrap;
			overflow: hidden;
			text-overflow: ellipsis;
		}

		button {
			border-radius: 999px;
			padding: 7px 18px;
		}
	}

	.note {
		padding: 4px 12px;
		color: $text;
	}

	// Readout and hints sit above the timeline and the time over its handle (Timeline.svelte).
	.readout {
		position: fixed;
		bottom: 68px;
		z-index: 8;
		background: $panel;
		border: 1px solid $line;
		border-radius: $radius;
		padding: 8px 10px;
		display: flex;
		flex-direction: column;
		gap: 2px;
		font-size: 12.5px;
		min-width: 230px;

		.xyz {
			font-family: $mono;
			font-variant-numeric: tabular-nums;
			text-align: left;
			padding: 2px 6px;
			margin: -2px -6px 2px;
		}

		.muted {
			color: $muted;
		}
	}

	.scale {
		position: fixed;
		right: 126px;
		bottom: 20px;
		z-index: 8;
		display: flex;
		flex-direction: column;
		align-items: center;
		gap: 3px;
		font-size: 12px;
		text-shadow: 0 0 3px $bg;

		div {
			height: 5px;
			background: #fff;
			border: 1px solid $bg;
		}

		// Above the timeline, on the left: the side bar has the right.
		@include phone {
			right: auto;
			left: 16px;
			bottom: calc(var(--peek) + 60px);
			align-items: flex-start;
		}
	}

	.hint {
		position: fixed;
		bottom: 68px;
		left: 50%;
		transform: translateX(-50%);
		background: $panel;
		border: 1px solid $line;
		border-radius: 8px;
		padding: 8px 14px;
		color: $muted;
		z-index: 9;
		pointer-events: none;
		max-width: 70vw;
		text-align: center;
	}

	.help-back {
		position: fixed;
		inset: 0;
		background: rgba(0, 0, 0, 0.45);
		z-index: 30;
	}

	.help {
		position: fixed;
		top: 50%;
		left: 50%;
		transform: translate(-50%, -50%);
		background: $panel;
		border: 1px solid $line;
		border-radius: 10px;
		padding: 16px 20px;
		z-index: 31;
		max-height: 85vh;
		overflow-y: auto;

		dl {
			display: grid;
			grid-template-columns: auto 1fr;
			gap: 6px 14px;
			margin: 0;
		}

		dd {
			margin: 0;
		}
	}

	kbd {
		font-family: $mono;
		font-size: 12px;
		background: $button;
		border: 1px solid $button-line;
		border-radius: 4px;
		padding: 1px 6px;
		white-space: nowrap;
	}
</style>
