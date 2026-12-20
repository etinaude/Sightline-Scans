<script lang="ts">
	// The Scans page's buttons for what was scanned: All, then each type the scans have, with how
	// many there are. Several can be on at once, showing the scans of any of them.
	import { browse } from '#lib/browse.svelte.ts';
	import type { TagT } from '#lib/info.ts';

	let { types, counts }: { types: TagT[]; counts: Map<string, number> } = $props();

	let all = $derived(!types.some((t) => browse.tags.includes(t.id)));
</script>

<div class="types" role="group" aria-label="What was scanned">
	<button class:on={all} aria-pressed={all} onclick={() => browse.everyType()}>All</button>
	{#each types as t (t.id)}
		{@const on = browse.tags.includes(t.id)}
		{@const n = counts.get(t.id) ?? 0}
		<button
			class:on
			aria-pressed={on}
			title={t.tip}
			disabled={!on && !n}
			onclick={() => browse.toggle(t.id)}
		>
			<svg viewBox="0 0 24 24" aria-hidden="true"><path d={t.icon} /></svg>
			{t.label}
			<span class="n">{n}</span>
		</button>
	{/each}
</div>

<style lang="scss">
	@use 'variables' as *;
	@use 'mixins' as *;

	.types {
		display: flex;
		flex-wrap: wrap;
		gap: 8px;

		@include phone {
			flex-wrap: nowrap;
		}
	}

	button {
		display: flex;
		align-items: center;
		gap: 7px;
		height: 36px;
		padding: 0 14px;
		border-radius: 18px;
		white-space: nowrap;

		@include phone {
			height: 42px;
			border-radius: 21px;
		}
	}

	.n {
		color: $muted;
	}

	svg {
		width: 18px;
		height: 18px;
		fill: none;
		stroke: $accent;
		stroke-width: 1.8;
		stroke-linecap: round;
		stroke-linejoin: round;
	}

	// Fewer rows of them in a narrow window.
	@media (max-width: 1100px) {
		:global(html:not(.mobile)) button {
			padding: 0 11px;

			svg {
				display: none;
			}
		}
	}
</style>
