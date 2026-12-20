<script lang="ts">
	// What's known about a saved scan, online or on this computer: the Info tab's Details, last in
	// the tab, so it also carries who made the scanner and where its code is.
	import FitTable from '#lib/components/FitTable.svelte';
	import { AUTHOR, REPO } from '#lib/site.ts';
	import type { ReportT, ViewHeaderT, WallsInfoT } from '#lib/types/types.ts';
	import { pointsAndSize } from '#lib/view.svelte.ts';

	let {
		merge,
		points,
		trims,
		removed = null,
		deleted = 0,
		walls,
		levelled,
		header = null
	}: {
		merge: ReportT | null;
		points: number | null;
		trims: number;
		removed?: number | null; // stray points the trims removed, when known
		deleted?: number; // points taken out as ghosts, by area or by time
		walls: WallsInfoT | null;
		levelled: boolean;
		header?: ViewHeaderT | null; // its view, once loaded: how big it is
	} = $props();
</script>

<section>
	<h2>Details</h2>
	{#if merge?.files?.length}
		<FitTable report={merge} />
	{/if}
	<ul>
		{#if points !== null}<li>{pointsAndSize(points, header)}</li>{/if}
		{#if trims}
			<li>
				Trimmed {trims === 1 ? 'once' : `${trims} times`}{removed !== null
					? `: ${removed.toLocaleString()} stray points removed`
					: ''}
			</li>
		{/if}
		{#if deleted}<li>Cleaned up: {deleted.toLocaleString()} points deleted</li>{/if}
		{#if walls}
			<li>
				Walls: {walls.triangles.toLocaleString()} triangles, {Math.round(walls.spacing_m * 100)} cm detail
			</li>
		{/if}
		<li>{levelled ? 'Levelled' : 'Not levelled'}</li>
	</ul>
	<!-- The whole address shown, so it can be found from a screenshot or a printout too. -->
	<p class="credit">
		Sightline Scans, by {AUTHOR.name} ({AUTHOR.handle}). Open source:
		<a href={REPO} target="_blank" rel="noopener">{REPO}</a>
	</p>
</section>

<style lang="scss">
	@use 'variables' as *;

	ul {
		margin: 8px 0 0;
		padding-left: 18px;
		font-size: 13px;
		line-height: 1.6;
	}

	.credit {
		margin: 16px 0 0;
		font-size: 12px;
		line-height: 1.6;
		color: $muted;

		a {
			color: $accent-l;
			text-decoration: none;
			overflow-wrap: anywhere;

			&:hover {
				color: $accent-l;
				text-decoration: underline;
			}
		}
	}
</style>
