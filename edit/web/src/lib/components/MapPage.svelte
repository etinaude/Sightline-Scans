<script lang="ts">
	// A page with a map: the 3D view, what's shown in its place until there's a map, and the panel
	// over its left side.
	import type { Snippet } from 'svelte';
	import Loader from '#lib/components/Loader.svelte';
	import Panel from '#lib/components/Panel.svelte';
	import Viewport from '#lib/components/Viewport.svelte';
	import type { TabIdT, TabT } from '#lib/tabs.ts';
	import { view } from '#lib/view.svelte.ts';

	let {
		placeholder,
		loading = false,
		hidden = $bindable(false),
		tabs,
		tab = $bindable(),
		heading,
		footer,
		onerror,
		children
	}: {
		placeholder: string;
		loading?: boolean; // the placeholder says what's loading, not what went wrong or what to do
		hidden?: boolean; // the panel
		tabs: TabT[];
		tab: TabIdT;
		heading: Snippet;
		footer?: Snippet;
		onerror: (title: string, text: string) => void; // the 3D view's
		children: Snippet; // the panel's sections
	} = $props();

	let panelWidth = $state(0);
</script>

<Viewport inset={panelWidth} {onerror} ontogglepanel={() => (hidden = !hidden)}>
	<div class="placeholder" style:left="{panelWidth}px">
		{#if view.unsupported}
			<p>This browser can't show 3D (WebGL)</p>
		{:else if loading}
			<Loader text={placeholder} size={96} />
		{:else}
			<p>{placeholder}</p>
		{/if}
	</div>
</Viewport>

<Panel bind:hidden bind:width={panelWidth} {tabs} bind:tab {heading} {footer} {children} />

<style lang="scss">
	@use 'variables' as *;
	@use 'mixins' as *;

	.placeholder {
		position: fixed;
		inset: 0;
		display: flex;
		align-items: center;
		justify-content: center;
		color: $muted;
		pointer-events: none;

		@include phone {
			bottom: var(--peek);
		}
	}

	p {
		font-size: 22px;
	}
</style>
