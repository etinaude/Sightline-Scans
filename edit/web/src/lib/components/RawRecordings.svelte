<script lang="ts">
	// The Publish page's choice of whether to publish the raw recordings with the scan, and which.
	import { fmtDuration, fmtSize } from '#lib/format.ts';
	import { recordingSize } from '#lib/publish.ts';
	import type { CloudRecordingT, RecordingsT } from '#lib/types/types.ts';

	let {
		recs,
		online,
		on = $bindable(),
		chosen = $bindable(),
		disabled,
		onchange
	}: {
		recs: RecordingsT; // those on this computer
		online: CloudRecordingT[]; // those published with it already
		on: boolean; // publish those chosen
		chosen: string[]; // their ids
		disabled: boolean;
		onchange: () => void;
	} = $props();

	// Those here, then any published with it that aren't any more.
	let choices = $derived([
		...recs.recordings.map((r) => ({ ...r, gone: false })),
		...online
			.filter((r) => !recs.recordings.some((here) => here.id === r.id))
			.map((r) => ({ ...r, folder: '', gone: true }))
	]);

	// Ticked or not, kept in the list's order (as they were recorded), which the zip's README keeps.
	function pick(id: string, ticked: boolean) {
		const ids = new Set(chosen);
		if (ticked) ids.add(id);
		else ids.delete(id);
		chosen = choices.map((r) => r.id).filter((i) => ids.has(i));
		onchange();
	}

	// When a recording started, from its id (ns since 1970).
	const started = (id: string) =>
		new Date(Number(id.slice(0, -6))).toLocaleString(undefined, {
			dateStyle: 'medium',
			timeStyle: 'short'
		});
</script>

<section>
	<h2>Raw recordings</h2>
	<p class="hint gap">
		The lidar's data as it was recorded, before any mapping, for others to map again. Large even
		compressed (about half), and in every download of the scan.
	</p>
	{#if choices.length}
		<label class="check">
			<input type="checkbox" bind:checked={on} {disabled} {onchange} />
			Publish the raw recordings
		</label>
		{#if on}
			{#if !recs.linked.length && !online.length}
				<p class="hint">Tick those it was made from.</p>
			{/if}
			<ul>
				{#each choices as r (r.id)}
					<li>
						<label class="check" title={r.folder || 'Online only: not on this computer'}>
							<input
								type="checkbox"
								checked={chosen.includes(r.id)}
								{disabled}
								onchange={(e) => pick(r.id, e.currentTarget.checked)}
							/>
							<span class="name">{r.name}</span>
							<span class="about">
								{[
									started(r.id),
									r.duration_s !== null && fmtDuration(r.duration_s),
									fmtSize(recordingSize(r)),
									r.gone && 'online only'
								]
									.filter(Boolean)
									.join(' · ')}
							</span>
						</label>
					</li>
				{/each}
			</ul>
		{/if}
	{:else}
		<p class="hint">No recordings (ROS 2 bags) were found in the scans folder.</p>
	{/if}
</section>

<style lang="scss">
	@use 'variables' as *;

	ul {
		margin: 4px 0 0;
		padding: 0;
		list-style: none;
	}

	.name {
		overflow: hidden;
		text-overflow: ellipsis;
		white-space: nowrap;
	}

	.about {
		margin-left: auto;
		flex-shrink: 0;
		color: $muted;
		font-size: 12px;
		font-variant-numeric: tabular-nums;
	}
</style>
