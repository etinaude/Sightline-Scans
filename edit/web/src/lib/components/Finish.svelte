<script lang="ts">
	// Finishing the map being edited (a new merge, or a scan from the library), and saving it.
	import { cleanup } from '#lib/cleanup.svelte.ts';
	import Alert from '#lib/components/Alert.svelte';
	import { cleaning } from '#lib/components/CleanupBar.svelte';
	import Progress from '#lib/components/Progress.svelte';
	import { tip } from '#lib/keys.ts';
	import { savedId } from '#lib/library.svelte.ts';
	import { isMerge, session } from '#lib/session.svelte.ts';
	import { tools } from '#lib/tools.svelte.ts';
	import type { CleanupT, StageT } from '#lib/types/types.ts';
	import { view } from '#lib/view.svelte.ts';

	let { stage }: { stage: StageT } = $props();

	let job = $derived(session.job);
	let stages = $derived(job.stages ?? []);
	let busy = $derived(job.state === 'running');
	// A clean-up's progress is in its bar, over the view, while that's up.
	let stepRunning = $derived(busy && !isMerge(job) && !(cleanup.kind && cleaning(job.task)));
	let walls = $derived(stage.walls.at(-1));
	let stale = $derived(!walls && stages.slice(0, -1).some((s) => s.walls.length));

	// Icons as SVG paths on a 24 px grid, drawn with a stroke.
	const CLEANERS: {
		kind: CleanupT;
		label: string;
		title: string;
		icon: string;
		run: () => void;
	}[] = [
		{
			kind: 'strays',
			label: 'Strays',
			title: 'Find stray points: dust, mist, small floating clumps',
			icon: 'M3 20c4-5 7-5 10-3s5 1 8-2M6 6h.01M11 9h.01M16 5h.01M19 9h.01M8 12h.01',
			run: () => cleanup.find('strays')
		},
		{
			kind: 'ghosts',
			label: 'Ghosts',
			title: tip('ghosts', 'Find ghosts: people walking by, walls drawn twice'),
			icon: 'M5 20V10a7 7 0 0 1 14 0v10l-2.5-2-2.2 2-2.3-2-2.3 2-2.2-2zM9.5 10.5h.01M14.5 10.5h.01',
			run: () => cleanup.find('ghosts')
		},
		{
			kind: 'area',
			label: 'Area',
			title: tip('area'),
			icon: 'M12 4c5 0 9 2.4 9 5.5S17 15 12 15 3 12.6 3 9.5 7 4 12 4zM7 14c-2.5 1.5.5 3-1 4.5S4 20 4 21',
			run: () => cleanup.area()
		}
	];
	const NAMES = { merge: '', strays: 'Strays', ghosts: 'Ghosts', area: 'Area', cut: 'Time' };
</script>

<section>
	<div class="head">
		<h2>Finish the map</h2>
		{#if session.undoable}
			<button class="undo" disabled={busy} title={tip('undo')} onclick={() => cleanup.undo()}>
				↶ Undo {session.undoable}
			</button>
		{/if}
	</div>
	<div class="step">
		<div class="cleaners">
			{#each CLEANERS as c (c.kind)}
				{@const blind = c.kind === 'ghosts' && !view.route}
				<button
					class:on={cleanup.kind === c.kind}
					aria-pressed={cleanup.kind === c.kind}
					disabled={busy || blind}
					title={blind ? 'This scan has no path saved, which ghosts are found by' : c.title}
					onclick={c.run}
				>
					<svg viewBox="0 0 24 24" aria-hidden="true"><path d={c.icon} /></svg>
					{c.label}
				</button>
			{/each}
		</div>
		{#if stages.length > 1}
			<ul class="done">
				{#each stages.slice(1) as s, i (i)}
					<li>{NAMES[s.kind]} <span>−{(s.info?.removed ?? 0).toLocaleString()}</span></li>
				{/each}
			</ul>
		{/if}
	</div>

	<div class="step">
		<div class="step-row">
			<button
				disabled={busy}
				title="Builds solid surfaces over the points. Gaps the lidar never saw stay open."
				onclick={() => session.runStep('walls', { detail: session.wallsDetail })}
			>
				Make walls
			</button>
			<select bind:value={session.wallsDetail} disabled={busy} aria-label="Wall detail">
				<option value="coarse">Coarse (10 cm)</option>
				<option value="normal">Normal (5 cm)</option>
				<option value="fine">Fine (3 cm)</option>
			</select>
		</div>
		{#if walls}
			<p class="status">
				Walls: {walls.triangles.toLocaleString()} triangles, {Math.round(walls.spacing_m * 100)} cm detail.
			</p>
		{:else if stale}
			<p class="status stale">The walls were made before this; make them again to match.</p>
		{/if}
	</div>

	<div class="step">
		<div class="step-row">
			<button
				disabled={busy}
				aria-pressed={tools.tool === 'level'}
				class:on={tools.tool === 'level'}
				title={tip('level')}
				onclick={() => tools.use('level')}
			>
				{tools.tool === 'level' ? `Levelling: ${tools.levelPoints.length} of 3` : 'Level the map'}
			</button>
			{#if view.level}
				<button disabled={busy} onclick={() => tools.unlevel()}>Undo levelling</button>
			{/if}
		</div>
		{#if view.level}
			<p class="status">
				Levelled from three floor points{tools.levelTilt !== null
					? `: the map turned ${tools.levelTilt.toFixed(1)}°`
					: ''}.
			</p>
			{#if (tools.levelTilt ?? 0) > 30}
				<p class="status stale">That's a big turn. Were those three points on the floor?</p>
			{/if}
		{/if}
	</div>

	{#if stepRunning}
		<div class="progress">
			<Progress progress={session.finishBar} message={session.finishMsg} />
		</div>
	{/if}
	{#if session.finishError}
		<Alert small title={session.finishError.title} text={session.finishError.text} />
	{/if}
	{#if stepRunning}
		<div class="buttons">
			<button onclick={() => session.cancel(true)}>Cancel</button>
		</div>
	{/if}

	<div class="step save">
		<label for="final-name">{session.source ? 'Save as a new scan' : 'Save as'}</label>
		<div class="step-row">
			<input
				id="final-name"
				type="text"
				spellcheck="false"
				autocomplete="off"
				maxlength="80"
				bind:value={session.finalName}
				onkeydown={(e) => {
					if (e.key === 'Enter') session.saveFinal();
				}}
			/>
			<button
				class="primary"
				disabled={busy}
				title={job.out_root ? `Into ${job.out_root}/<name>/, with its walls if made` : undefined}
				onclick={() => session.saveFinal()}
			>
				Save
			</button>
		</div>
		<p class="hint">
			{session.source
				? 'It keeps this scan’s Info (place, description, photo, files…).'
				: 'Its place, notes and the rest go in its Info tab, once saved.'}
		</p>
		{#if job.saved}
			<p class="ok">Saved <span class="path">{job.saved.dir}</span></p>
			<div class="buttons">
				<a class="button" href="/local/{savedId(job.saved.dir)}">Open it</a>
				<button onclick={() => session.reveal('final')}>Open folder</button>
			</div>
		{/if}
	</div>
</section>

<style lang="scss">
	@use 'variables' as *;

	.head {
		display: flex;
		align-items: baseline;
		justify-content: space-between;

		.undo {
			padding: 2px 8px;
			font-size: 12.5px;
			background: none;
			border-color: transparent;
			color: $muted;

			&:hover:not(:disabled) {
				color: $text;
				background: $button;
			}
		}
	}

	.step {
		margin-bottom: 14px;

		&.save {
			border-top: 1px solid $line;
			padding-top: 12px;
			margin: 14px 0 0;

			label {
				display: block;
				color: $muted;
				margin-bottom: 6px;
			}
		}
	}

	.step.save .hint {
		margin: 6px 0 0;
		font-size: 12.5px;
	}

	.cleaners {
		display: grid;
		grid-template-columns: repeat(3, 1fr);
		gap: 8px;

		button {
			display: flex;
			flex-direction: column;
			align-items: center;
			gap: 4px;
			padding: 9px 4px 7px;

			&.on {
				border-color: $removed;
				background: rgba($removed, 0.14);
			}
		}

		svg {
			width: 22px;
			height: 22px;
			fill: none;
			stroke: currentColor;
			stroke-width: 1.7;
			stroke-linecap: round;
			stroke-linejoin: round;
		}
	}

	.done {
		list-style: none;
		margin: 8px 0 0;
		padding: 0;
		font-size: 12.5px;
		line-height: 1.6;
		color: $muted;

		li {
			display: flex;
			justify-content: space-between;
		}

		span {
			font-variant-numeric: tabular-nums;
		}
	}

	.step-row {
		display: flex;
		gap: 8px;
		align-items: center;

		button {
			flex: none;
		}

		select,
		input {
			flex: 1;
			min-width: 0;
		}
	}

	.status {
		font-size: 12.5px;
		line-height: 1.45;
		margin: 6px 0 0;

		&.stale {
			color: $warn;
		}
	}

	.progress {
		margin: 4px 0 8px;
	}

	.ok {
		color: $ok;
		font-weight: 600;
		margin: 10px 0 2px;
	}
</style>
