<script lang="ts">
	// How well each file of a merge fitted the ones before it (report.json's files).
	import type { ReportT } from '#lib/types/types.ts';

	let { report }: { report: ReportT } = $props();

	const pct = (x: number) => `${Math.round(x * 100)}%`;
</script>

<table>
	<thead>
		<tr>
			<th>File</th>
			<th>Points</th>
			<th title="Share of the file lying on the files fitted before it">Overlap</th>
			<th title="Share of that overlap lying on their surfaces">Agrees</th>
			<th title="Typical distance between the overlapping surfaces">RMS</th>
		</tr>
	</thead>
	<tbody>
		{#each report.files as f (f.index)}
			<tr>
				<td title={f.label + (f.index === 0 ? ' (sets the frame)' : '')}>{f.label}</td>
				<td>{f.points_used?.toLocaleString() ?? '—'}</td>
				{#if f.fit}
					<td>{pct(f.fit.overlap)}</td>
					<td>{pct(f.fit.agreement)}</td>
					<td>{(f.fit.rms_m * 100).toFixed(1)} cm</td>
				{:else}
					<td title="The others were fitted to this one">—</td>
					<td></td>
					<td></td>
				{/if}
			</tr>
		{/each}
	</tbody>
</table>

<style lang="scss">
	@use 'variables' as *;

	table {
		width: 100%;
		border-collapse: collapse;
		font-size: 12.5px;
	}

	th,
	td {
		text-align: right;
		padding: 3px 4px;
		border-bottom: 1px solid $line;
		white-space: nowrap;

		&:first-child {
			text-align: left;
			max-width: 110px;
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
