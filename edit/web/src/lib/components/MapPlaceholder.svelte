<script lang="ts">
	// What a map page shows in place of the 3D view until there's a map.
	import Loader from '#lib/components/Loader.svelte';
	import { view } from '#lib/view.svelte.ts';

	// full: the panel is hidden. busy: the text says what's loading, not what went wrong.
	let { text, full, busy }: { text: string; full: boolean; busy: boolean } = $props();
</script>

<div class="placeholder" class:full>
	{#if view.unsupported}
		<p class="big">This browser can't show 3D (WebGL)</p>
	{:else if busy}
		<Loader {text} size={96} />
	{:else}
		<p class="big">{text}</p>
	{/if}
</div>

<style lang="scss">
	@use 'variables' as *;
	@use 'mixins' as *;

	.placeholder {
		position: fixed;
		inset: 0 0 0 $panel-width;
		display: flex;
		align-items: center;
		justify-content: center;
		color: $muted;
		pointer-events: none;

		&.full {
			left: 0;
		}

		@include phone {
			inset: 0 0 var(--peek) 0;
		}

		.big {
			font-size: 22px;
		}
	}
</style>
