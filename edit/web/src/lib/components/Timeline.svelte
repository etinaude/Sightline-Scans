<script lang="ts">
	// The timeline along the bottom of the view, styled after the side bar (RangeBar): the map as it was
	// made, by the recording's clock when the scanner's path was saved, else in the order its
	// points were recorded. Click or drag to jump; the button plays from there.
	// While the scan is edited, its ends drag in to be cut off (cleanup.svelte.ts). With a path,
	// the eye rides along it: the scan seen from the scanner as it played, at a speed beside the end.
	import { cleanup } from '#lib/cleanup.svelte.ts';
	import { tip } from '#lib/keys.ts';
	import { phone } from '#lib/phone.svelte.ts';
	import { tools } from '#lib/tools.svelte.ts';
	import { view } from '#lib/view.svelte.ts';

	let { inset }: { inset: number } = $props();

	let track = $state<HTMLDivElement>();
	let hover = $state<number | null>(null); // the share of the way under the pointer
	let drag = $state<{ resume: boolean } | null>(null);

	let at = $derived(view.reveal ?? 1);
	const pct = (share: number) => `${share * 100}%`;

	function shareAt(clientX: number) {
		const r = track!.getBoundingClientRect();
		return Math.min(1, Math.max(0, (clientX - r.left) / r.width));
	}

	// Like a video's: a drag while playing carries on playing from where it's let go.
	function grab(e: PointerEvent) {
		if (e.button !== 0) return;
		e.preventDefault();
		(e.currentTarget as Element).setPointerCapture(e.pointerId);
		drag = { resume: view.playing };
		view.scrub(shareAt(e.clientX));
	}

	function move(e: PointerEvent) {
		hover = shareAt(e.clientX);
		if (drag) view.scrub(hover);
	}

	function release() {
		if (drag?.resume) view.play();
		drag = null;
	}

	// Where a key moves a handle to from a share of the way, or null for another key.
	function keyed(e: KeyboardEvent, from: number) {
		const step = e.shiftKey ? 0.1 : 0.01;
		const moves: Record<string, number> = {
			ArrowRight: from + step,
			ArrowUp: from + step,
			ArrowLeft: from - step,
			ArrowDown: from - step,
			Home: 0,
			End: 1
		};
		if (!(e.key in moves)) return null;
		e.preventDefault();
		return Math.min(1, Math.max(0, moves[e.key]));
	}

	function key(e: KeyboardEvent) {
		const to = keyed(e, at);
		if (to !== null) view.scrub(to);
	}

	const ENDS = [
		{ end: 0, side: 'start', label: 'Cut off the start' },
		{ end: 1, side: 'end', label: 'Cut off the end' }
	] as const;
	const SNAP = 8; // px from the playhead, or the timeline's own end, that a grip goes to it
	let gripped = $state<0 | 1 | null>(null);

	function grip(e: PointerEvent, end: 0 | 1) {
		if (e.button !== 0 || cleanup.busy) return;
		e.preventDefault();
		e.stopPropagation(); // not the timeline's own drag
		(e.currentTarget as Element).setPointerCapture(e.pointerId);
		view.pause();
		gripped = end;
	}

	function pull(e: PointerEvent) {
		if (gripped === null) return;
		e.stopPropagation();
		const share = shareAt(e.clientX);
		const width = track!.getBoundingClientRect().width;
		const snap = [gripped, at].find((s) => Math.abs(s - share) * width < SNAP);
		cleanup.trim(gripped, snap ?? share);
	}

	function pulled(e: KeyboardEvent, end: 0 | 1) {
		const to = keyed(e, cleanup.range[end]);
		if (to === null) return;
		e.stopPropagation();
		cleanup.trim(end, to);
	}
</script>

<!-- On a phone a tool's buttons take its place (Viewport). -->
<div
	class="timeline"
	hidden={phone.on && tools.tool !== 'none'}
	style:left="{phone.on ? 16 : inset + 16}px"
>
	<button
		class="round"
		aria-label={view.playing ? 'Pause' : 'Play the scan'}
		title={tip(
			'play',
			view.route
				? 'Play the scan by the clock: the scanner walks its path, and the points appear as it scanned them, the newest brighter'
				: 'Play the scan: its points appear in the order they were recorded, the newest brighter'
		)}
		onclick={() => (view.playing ? view.pause() : view.play())}
	>
		<svg viewBox="0 0 10 10" aria-hidden="true">
			{#if view.playing}
				<rect x="1.5" y="1" width="2.5" height="8" rx="0.6" />
				<rect x="6" y="1" width="2.5" height="8" rx="0.6" />
			{:else}
				<path d="M2 1 L9 5 L2 9 Z" />
			{/if}
		</svg>
	</button>
	{#if view.route}
		<button
			class="round"
			class:on={view.following}
			aria-pressed={view.following}
			aria-label="Scanner’s view"
			title={tip(
				'ride',
				view.following
					? 'Back to the view before'
					: 'Scanner’s view: ride along its path as the scan plays, looking the way it went'
			)}
			onclick={() => view.follow(!view.following)}
		>
			<svg viewBox="0 0 16 16" aria-hidden="true">
				<path class="lid" d="M1.5 8 C4 3.8 12 3.8 14.5 8 C12 12.2 4 12.2 1.5 8 Z" />
				<circle cx="8" cy="8" r="2.4" />
			</svg>
		</button>
	{/if}
	<span class="end start">{view.moment(0)}</span>
	<div
		class="track"
		class:dragging={drag !== null}
		class:edited={tools.canEdit}
		bind:this={track}
		role="presentation"
		title="Click or drag to go to that moment of the scan"
		onpointerdown={grab}
		onpointermove={move}
		onpointerleave={() => drag || (hover = null)}
		onpointerup={release}
		onpointercancel={release}
	>
		{#if view.reveal !== null}<div class="done" style:width={pct(at)}></div>{/if}
		{#if tools.canEdit}
			{#each ENDS as { end, side, label } (side)}
				{@const share = cleanup.range[end]}
				{@const moved = share !== end}
				{#if moved}
					<div class="cut {side}" style:width={pct(Math.abs(end - share))}></div>
				{/if}
				<div
					class="grip {side}"
					class:moved
					style:left={pct(share)}
					role="slider"
					tabindex="0"
					title={label}
					aria-label={label}
					aria-valuemin={0}
					aria-valuemax={1}
					aria-valuenow={share}
					aria-valuetext={view.moment(share)}
					onpointerdown={(e) => grip(e, end)}
					onpointermove={pull}
					onpointerup={() => (gripped = null)}
					onpointercancel={() => (gripped = null)}
					onkeydown={(e) => pulled(e, end)}
				>
					{#if moved}<span class="value">{view.moment(share)}</span>{/if}
				</div>
			{/each}
		{/if}
		{#if hover !== null && !drag && gripped === null}
			<div class="tick" style:left={pct(hover)}><span>{view.moment(hover)}</span></div>
		{/if}
		<div
			class="handle"
			class:on={view.reveal !== null}
			style:left={pct(at)}
			role="slider"
			tabindex="0"
			aria-label={view.route === null
				? 'How much of the scan is shown, in the order it was recorded'
				: 'How far into the recording'}
			aria-valuemin={0}
			aria-valuemax={1}
			aria-valuenow={at}
			aria-valuetext={view.reveal === null ? 'All of it' : view.moment(at)}
			onkeydown={key}
		>
			{#if view.reveal !== null}<span class="value">{view.moment(at)}</span>{/if}
		</div>
	</div>
	<span class="end" class:faded={view.reveal !== null}>{view.moment(1)}</span>
	{#if view.following}
		<button
			class="speed"
			title="Times as fast as it was scanned: click for faster"
			onclick={() => view.faster()}
		>
			{view.speed}×
		</button>
	{/if}
</div>

<style lang="scss">
	@use 'variables' as *;
	@use 'mixins' as *;

	// Ends left of the scale bar (Viewport's .scale: 126 px from the right, at most ~125 px wide).
	.timeline {
		position: fixed;
		right: 268px;
		bottom: 16px;
		height: 22px;
		z-index: 8;
		display: flex;
		align-items: center;
		gap: 10px;
		user-select: none;
		touch-action: none;

		// The whole width, above the folded sheet; clear of the side bar's foot on the right.
		@include phone {
			right: 16px;
			bottom: calc(var(--peek) + 14px);
			height: 40px;
			gap: 12px;
		}
	}

	.round {
		flex: none;
		width: 24px;
		height: 24px;
		padding: 0;
		border-radius: 50%;
		display: grid;
		place-items: center;

		svg {
			width: 10px;
			height: 10px;
			fill: currentColor;
		}

		// The eye is wider than the play sign.
		svg:has(.lid) {
			width: 14px;
			height: 14px;
		}

		.lid {
			fill: none;
			stroke: currentColor;
			stroke-width: 1.4;
		}

		@include phone {
			width: 40px;
			height: 40px;

			&:not(.on) {
				background: $panel-solid;
			}

			svg,
			svg:has(.lid) {
				width: 16px;
				height: 16px;
			}
		}
	}

	.speed {
		flex: none;
		height: 22px;
		min-width: 36px;
		padding: 0 6px;
		font-size: 11.5px;
		font-variant-numeric: tabular-nums;

		@include phone {
			height: 40px;
			background: $panel-solid;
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

		// Room for the track: the handle says where it is while it's moved.
		&.start {
			@include phone {
				display: none;
			}
		}
	}

	.track {
		position: relative;
		flex: 1;
		min-width: 0;
		height: 8px;
		border-radius: 4px;
		background: linear-gradient(to right, #3d4654, #6b7686);
		box-shadow: 0 0 0 1px rgba(0, 0, 0, 0.6);
		cursor: pointer;

		&::before {
			// A wider target than the visible track.
			content: '';
			position: absolute;
			inset: -10px -6px;
		}

		&.dragging {
			cursor: ew-resize;
		}

		// Room for the grips beyond its ends.
		&.edited {
			margin: 0 14px;
		}
	}

	// Outside the part kept, so the playhead can be at its very end.
	.grip {
		position: absolute;
		top: 50%;
		width: 11px;
		height: 26px;
		margin-top: -13px;
		background: $muted;
		cursor: ew-resize;
		z-index: 2;

		&.start {
			margin-left: -17px;
			border-radius: 6px 2px 2px 6px;
		}

		&.end {
			margin-left: 6px;
			border-radius: 2px 6px 6px 2px;
		}

		// The ridge to hold it by.
		&::after {
			content: '';
			position: absolute;
			inset: 8px 5px;
			background: $bg;
		}

		// A wider target, away from the playhead's.
		&::before {
			content: '';
			position: absolute;
			inset: -6px 0;
		}

		&.start::before {
			left: -10px;
		}

		&.end::before {
			right: -10px;
		}

		&:hover {
			background: $text;
		}

		&.moved {
			background: $removed;
		}

		&:focus-visible {
			outline: 2px solid $accent;
			outline-offset: 2px;
		}

		.value {
			position: absolute;
			bottom: calc(100% + 4px);
			left: 50%;
			transform: translateX(-50%);
			border-color: $removed;
		}
	}

	.cut {
		position: absolute;
		top: 0;
		bottom: 0;
		border-radius: 4px;
		background: $removed;
		pointer-events: none;

		&.start {
			left: 0;
		}

		&.end {
			right: 0;
		}
	}

	.done {
		position: absolute;
		left: 0;
		top: 0;
		bottom: 0;
		border-radius: 4px;
		background: $accent;
		opacity: 0.55;
		pointer-events: none;
	}

	.tick {
		position: absolute;
		top: -5px;
		bottom: -5px;
		width: 0;
		border-left: 2px solid #fff;
		pointer-events: none;

		span {
			position: absolute;
			bottom: calc(100% + 8px);
			transform: translateX(-50%);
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
		top: 50%;
		width: 10px;
		height: 22px;
		margin: -11px 0 0 -5px;
		border-radius: 5px;
		background: $button-l;
		border: 2px solid $muted;
		cursor: ew-resize;
		z-index: 1;

		&.on {
			background: $accent;
			border-color: #fff;
		}

		// A finger-sized target around the slim handle.
		&::before {
			content: '';
			position: absolute;
			inset: -12px -16px;
		}

		&:focus-visible {
			outline: 2px solid $accent;
			outline-offset: 2px;
		}

		.value {
			position: absolute;
			bottom: calc(100% + 6px);
			left: 50%;
			transform: translateX(-50%);
			border-color: $accent;
		}
	}
</style>
