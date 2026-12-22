<script lang="ts">
	// The Publish page's choice of how far apart the points shown online are: slid or typed, with
	// about how many points it keeps, then the making of the copies at it.
	import { onDestroy } from 'svelte';
	import { buildText } from '#lib/api.ts';
	import Alert from '#lib/components/Alert.svelte';
	import Progress from '#lib/components/Progress.svelte';
	import { countText, pointsText } from '#lib/format.ts';
	import { publisher } from '#lib/publish.svelte.ts';
	import {
		cmText,
		estimate,
		SLIDER_MAX,
		SPACING,
		SPACING_MAX,
		SPACING_MIN,
		toSpacing
	} from '#lib/spacing.ts';
	import type { ManifestT } from '#lib/types/types.ts';

	let {
		scanId,
		previewError,
		onchoose
	}: {
		scanId: string;
		previewError: string | null; // why the copies made can't be shown
		onchoose: (cm: number) => Promise<void>; // resolves once the copies at it are being made
	} = $props();

	// Fewer points than this look coarse online (each is drawn bigger, so not sparse).
	const FEW = 10_000;
	const SETTLE = 400; // ms the slider rests before its spacing is asked for

	let slid = $state<number | null>(null); // a spacing slid or typed, not yet asked for
	let typed = $state('');
	let typing = false; // the box has focus: what's typed there stays as typed
	let asking: ReturnType<typeof setTimeout> | undefined;
	// The copies made last, whose counts are estimated from while others are made.
	let last = $state.raw<ManifestT | null>(null);

	let ours = $derived(publisher.scanId === scanId); // else another scan is uploading
	let m = $derived(ours ? publisher.manifest : null);
	let preparing = $derived(ours && publisher.stage === 'preparing');
	let uploading = $derived(publisher.stage === 'uploading');
	// The one used once the copies are made, which can be coarser than the one asked for.
	let spacing = $derived(m ? m.spacing : ours ? publisher.spacing : SPACING);
	let shown = $derived(slid ?? spacing);
	let estimating = $derived(slid ?? (preparing ? publisher.spacing : null));
	let guess = $derived(
		estimating !== null && last ? estimate(last.options, estimating, last.points) : null
	);
	// Why the spacing asked for wasn't used: it'd keep more points than the viewer handles well.
	let overNote = $derived.by(() => {
		const asked = publisher.spacing;
		if (!m || m.spacing === asked) return null;
		const n = m.options.find((o) => o.spacing === asked)?.points;
		return `${cmText(asked)} keeps ${n ? pointsText(n) : 'too many points'}, over the viewer's ${m.smallMax / 1e6} M: using ${cmText(m.spacing)}.`;
	});
	let coarse = $derived(
		m !== null &&
			m.smallPoints < FEW &&
			m.options.some((o) => o.spacing < m.spacing && o.points > m.smallPoints)
	);

	$effect(() => {
		if (m) last = m;
	});

	const boxText = (cm: number) => String(Number(cm.toFixed(1)));

	// The box shows the spacing, but not over what's being typed in it.
	$effect(() => {
		const text = boxText(shown);
		if (!typing) typed = text;
	});

	// Once the page has gone, a spacing still to be asked for isn't this scan's any more.
	onDestroy(() => clearTimeout(asking));

	// Shown at once, but asked for only once it rests, as each one is a new set of copies to make.
	function choose(cm: number, wait = 0) {
		const s = toSpacing(cm);
		if (s === null) return;
		slid = s;
		clearTimeout(asking);
		asking = setTimeout(ask, wait);
	}

	function ask() {
		if (slid === null) return;
		const cm = slid;
		onchoose(cm).finally(() => {
			if (slid === cm) slid = null;
		});
	}

	const inBox = () => toSpacing(parseFloat(typed.replace(',', '.')));

	// Enter, or leaving the box, asks for what's in it, unless it's what's used already (the box
	// was only passed through) or no number.
	function askTyped() {
		const cm = inBox();
		if (cm === null || cm === spacing) backToUsed();
		else {
			choose(cm);
			typed = boxText(cm);
		}
	}

	function backToUsed() {
		slid = null;
		typed = boxText(spacing);
	}
</script>

<section>
	<h2 id="spacing-label">Points shown online</h2>
	<div class="spacing">
		<input
			type="range"
			min={SPACING_MIN}
			max={SLIDER_MAX}
			step="0.5"
			aria-labelledby="spacing-label"
			aria-valuetext="One point every {cmText(shown)}"
			disabled={uploading}
			value={Math.min(shown, SLIDER_MAX)}
			oninput={(e) => (slid = toSpacing(e.currentTarget.valueAsNumber))}
			onchange={(e) => choose(e.currentTarget.valueAsNumber, SETTLE)}
		/>
		<label class="cm">
			<input
				type="text"
				inputmode="decimal"
				aria-label="Point spacing in centimetres"
				title="{SPACING_MIN} to {SPACING_MAX} cm, to the millimetre"
				disabled={uploading}
				bind:value={typed}
				onfocus={() => (typing = true)}
				oninput={() => (slid = inBox() ?? slid)}
				onkeydown={(e) => {
					if (e.key === 'Enter') askTyped();
					if (e.key === 'Escape') backToUsed();
				}}
				onblur={() => {
					typing = false;
					askTyped();
				}}
			/>
			cm
		</label>
	</div>
	{#if guess !== null && last && estimating !== m?.spacing}
		<p class={guess > last.smallMax ? 'note warn' : 'hint'}>
			About {pointsText(guess)}{guess > last.smallMax
				? `: over the viewer's ${last.smallMax / 1e6} M`
				: ''}
		</p>
	{/if}
	{#if preparing}
		<Progress
			progress={publisher.build?.progress ?? 0}
			message={buildText(publisher.build, 'Starting…')}
		/>
		<div class="buttons"><button onclick={() => publisher.cancelPrepare()}>Cancel</button></div>
	{:else if m && shown === m.spacing}
		<p class="hint">Keeps {countText(m.smallPoints)} of {pointsText(m.points)}</p>
		{#if overNote}<p class="note warn">{overNote}</p>{/if}
		{#if coarse}
			<p class="note">Only {m.smallPoints.toLocaleString()} points: may look coarse online.</p>
		{/if}
		{#if previewError}<Alert title="Couldn't show it" text={previewError} small />{/if}
	{:else if ours && (publisher.stage === 'failed' || publisher.stage === 'idle')}
		{#if publisher.stage === 'failed'}
			<Alert title="Couldn't make the copies" text={publisher.error ?? ''} small />
		{:else}
			<p class="hint">Cancelled: there's nothing to publish until its copies are made.</p>
		{/if}
		<div class="buttons">
			<button onclick={() => publisher.prepare(scanId, publisher.spacing)}>Try again</button>
		</div>
	{/if}
</section>

<style lang="scss">
	@use 'variables' as *;

	.spacing {
		display: flex;
		align-items: center;
		gap: 10px;

		input[type='range'] {
			flex: 1;
			min-width: 0;
		}
	}

	.cm {
		display: flex;
		align-items: center;
		gap: 5px;
		font-size: 13px;
		color: $muted;

		input {
			width: 58px;
			padding: 4px 6px;
			text-align: right;
			font-variant-numeric: tabular-nums;
			color: $text;
		}
	}
</style>
