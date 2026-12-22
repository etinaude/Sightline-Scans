<script lang="ts">
	// How the map is drawn. The website colours by height or intensity only (MODES).
	import Segmented from '#lib/components/Segmented.svelte';
	import { tip } from '#lib/keys.ts';
	import { phone } from '#lib/phone.svelte.ts';
	import type { ColourModeT, ViewHeaderT } from '#lib/types/types.ts';
	import { NO_FIT_CSS, PALETTE, VIRIDIS_CSS } from '#lib/viewer/colours.ts';
	import { clock } from '#lib/viewer/route.ts';
	import { FIT_MAX_M } from '#lib/viewer/shaders.ts';
	import { MODES, view } from '#lib/view.svelte.ts';

	let { header }: { header: ViewHeaderT } = $props();

	let fit = $derived(header.fit ?? null);
	const cm = (v: number | null) => (v === null ? '—' : `${v.toFixed(1)} cm`);
	let duration = $derived(view.route ? view.route.end - view.route.start : null);
	// Why a colouring can't be chosen, or false; its tooltip says so only then.
	const colour = (value: ColourModeT, label: string, why: string | false) => ({
		value,
		label,
		disabled: !!why,
		title: why || undefined
	});
	let colours = $derived(
		[
			colour('height', 'Height', false),
			colour('scan', 'Scan', header.labels.length < 2 && 'Needs two or more scans'),
			colour('intensity', 'Intensity', !header.intensity && 'These files have no intensity'),
			colour('fit', 'Fit', !fit && 'Where the scans disagree: needs a merge of two or more')
		].filter((o) => MODES.includes(o.value))
	);
</script>

<section>
	<Segmented
		label="View from"
		value={view.projection}
		onselect={(p) => view.setProjection(p)}
		options={[
			{ value: '3d', label: '3D', title: tip('3d') },
			{ value: 'plan', label: 'Plan', title: tip('plan') },
			{ value: 'elevation', label: 'Elevation', title: tip('elevation') }
		]}
	/>
	{#if view.hasMesh}
		<div class="gap"></div>
		<Segmented
			label="Show"
			value={view.showing}
			onselect={(v) => view.setShow(v)}
			options={[
				{ value: 'points', label: 'Points' },
				{ value: 'walls', label: 'Walls' },
				{ value: 'both', label: 'Both' }
			]}
		/>
	{/if}
	<div class="gap"></div>
	<Segmented
		label="Colour by"
		value={view.mode}
		onselect={(m) => view.setMode(m)}
		options={colours}
	/>
	<!-- Height's and intensity's legend is the bar on the right of the view, which filters by them. -->
	{#if view.mode === 'scan' || view.mode === 'fit'}
		<div class="legend">
			{#if view.mode === 'scan'}
				{#each header.labels as label, i (i)}
					<div class="item">
						<span class="swatch" style:background={PALETTE[i % PALETTE.length]}></span>
						<span title={label}>{label}</span>
					</div>
				{/each}
			{:else if view.mode === 'fit' && fit}
				<div class="ramp" style:background={VIRIDIS_CSS}></div>
				<div class="ends">
					<span>0</span><span>scans disagree by</span><span>
						{Math.round(view.fitMax * 100)} cm
					</span>
				</div>
				<div class="item">
					<span class="swatch" style:background={NO_FIT_CSS}></span>
					<span>not seen by two scans</span>
				</div>
				<label class="row">
					Top of the colours
					<input
						type="range"
						min="1"
						max={FIT_MAX_M * 100}
						step="0.5"
						value={view.fitMax * 100}
						oninput={(e) => view.setFitMax(Number(e.currentTarget.value) / 100)}
					/>
				</label>
				<table>
					<thead>
						<tr>
							<th>Scan</th>
							<th title="Half the checked points are closer than this">Median</th>
							<th title="95% of the checked points are closer than this">95%</th>
						</tr>
					</thead>
					<tbody>
						{#each fit.scans as s, i (i)}
							<tr>
								<td title={header.labels[i]}>{header.labels[i]}</td>
								<td>{cm(s.median_cm)}</td>
								<td>{cm(s.p95_cm)}</td>
							</tr>
						{/each}
					</tbody>
				</table>
				{#if fit.worst}
					<div class="buttons">
						<button onclick={() => fit.worst && view.lookAt(fit.worst)}>
							Show the worst spot ({cm(fit.worst_cm)})
						</button>
					</div>
				{/if}
			{/if}
		</div>
	{/if}
	{#if view.route}
		<label
			class="row"
			title="The line the scanner took, faint where walls hide it. Playing the scan follows it."
		>
			<span>
				<input
					type="checkbox"
					checked={view.showPath}
					onchange={(e) => view.setShowPath(e.currentTarget.checked)}
				/>
				Where the scanner went
			</span>
			<!-- The phone's timeline, always in sight, says it already. -->
			{#if !phone.on}<span class="hint">{clock(duration ?? 0)}</span>{/if}
		</label>
	{/if}
	<!-- Flying steers with the mouse and keys. -->
	{#if !phone.on}
		<div class="buttons">
			<button onclick={() => view.startFlying()} title={tip('fly')}>
				{view.flying ? 'Flying (Esc stops)' : 'Fly through'}
			</button>
		</div>
	{/if}
</section>

<style lang="scss">
	@use 'variables' as *;

	.gap {
		height: 8px;
	}

	.legend {
		margin: 10px 0 4px;
		font-size: 12.5px;
	}

	.ramp {
		height: 10px;
		border-radius: 3px;
	}

	.ends {
		display: flex;
		justify-content: space-between;
		color: $muted;
		margin-top: 3px;
	}

	.item {
		display: flex;
		align-items: center;
		gap: 8px;
		margin: 3px 0;

		span:last-child {
			overflow: hidden;
			text-overflow: ellipsis;
			white-space: nowrap;
		}
	}

	.swatch {
		width: 12px;
		height: 12px;
		border-radius: 3px;
		flex: none;
	}

	table {
		width: 100%;
		border-collapse: collapse;
		margin-top: 6px;
	}

	th,
	td {
		text-align: right;
		padding: 2px 4px;
		border-bottom: 1px solid $line;

		&:first-child {
			text-align: left;
			max-width: 150px;
			overflow: hidden;
			text-overflow: ellipsis;
			white-space: nowrap;
		}
	}

	th {
		color: $muted;
		font-weight: 500;
	}
</style>
