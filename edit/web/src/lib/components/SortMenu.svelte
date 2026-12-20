<script lang="ts">
	// How the Scans page is ordered: a button saying how, over the browser's own picker (which
	// phones show as a wheel or a sheet).
	import { SORTS, type SortT } from '#lib/scanlist.ts';

	let { value = $bindable() }: { value: SortT } = $props();

	let label = $derived(SORTS.find((s) => s.value === value)?.label);
</script>

<label class="sort">
	<span class="muted">Sort</span>
	<span>{label}</span>
	<svg viewBox="0 0 24 24" aria-hidden="true"><path d="m7 10 5 5 5-5" /></svg>
	<select aria-label="Sort by" bind:value>
		{#each SORTS as s (s.value)}
			<option value={s.value}>{s.label}</option>
		{/each}
	</select>
</label>

<style lang="scss">
	@use 'variables' as *;
	@use 'mixins' as *;

	.sort {
		position: relative;
		display: flex;
		align-items: center;
		gap: 6px;
		height: 36px;
		padding: 0 8px 0 12px;
		border-radius: 18px;
		white-space: nowrap;
		cursor: pointer;

		&:hover {
			background: $button;
		}

		&:focus-within {
			@include focus-ring;
		}
	}

	.muted {
		color: $muted;
	}

	svg {
		width: 16px;
		height: 16px;
		fill: none;
		stroke: $muted;
		stroke-width: 2;
		stroke-linecap: round;
		stroke-linejoin: round;
	}

	// Over the whole button, invisible: pressing anywhere on it opens the picker. 16 px, or a phone
	// zooms in.
	select {
		position: absolute;
		inset: 0;
		width: 100%;
		height: 100%;
		opacity: 0;
		font-size: 16px;
		cursor: pointer;
	}
</style>
