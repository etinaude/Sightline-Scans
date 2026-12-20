<script lang="ts">
	// The merge's outcome: how well each file fitted, warnings, and the files written.
	import { downloadUrl } from '#lib/api.ts';
	import FitTable from '#lib/components/FitTable.svelte';
	import { session } from '#lib/session.svelte.ts';
	import type { ResultT } from '#lib/types/types.ts';

	const DOWNLOADS = ['merged.pcd', 'merged.ply', 'report.json'];

	let { result }: { result: ResultT } = $props();

	let report = $derived(result.out_dir && result.report ? result.report : null);
	let title = $derived.by(() => {
		if (report)
			return `Merged ${report.files.length} files: ${report.points.toLocaleString()} points`;
		const labels = result.labels ?? [];
		const label = labels[0] || 'the file';
		return labels.length === 1 && session.files.length > 1
			? `All the files are the same; showing ${label}`
			: `Showing ${label}`;
	});
</script>

<section>
	<h2>{title}</h2>
	{#if report}
		<FitTable {report} />
	{/if}
	{#if result.warnings?.length}
		<ul class="warnings">
			<!-- Not keyed by their text: two can read the same, and a keyed list throws then. -->
			{#each result.warnings as w}
				<li>{w}</li>
			{/each}
		</ul>
	{/if}
	{#if report}
		<p class="path">{result.out_dir}</p>
		<div class="buttons">
			{#each DOWNLOADS as name (name)}
				<a class="button" href={downloadUrl(session.jobId ?? '', name)} download={name}>{name}</a>
			{/each}
			<button onclick={() => session.reveal('merge')}>Open folder</button>
		</div>
	{/if}
</section>

<style lang="scss">
	@use 'variables' as *;

	h2 {
		color: $ok;
	}

	.warnings {
		padding-left: 18px;
		color: $warn;
		font-size: 12.5px;
	}
</style>
