<script lang="ts">
	// What the keys and the mouse do on a map page: those that do something on this one.
	import { KEYS, type KeyIdT } from '#lib/keys.ts';
	import { tools } from '#lib/tools.svelte.ts';
	import { view } from '#lib/view.svelte.ts';

	let { onclose }: { onclose: () => void } = $props();

	const IDS = Object.keys(KEYS) as KeyIdT[];
	const EDITING: KeyIdT[] = ['level', 'ghosts', 'area', 'delete', 'undo'];

	function works(id: KeyIdT) {
		if (id === 'marker') return tools.canMark;
		if (id === 'ride') return view.route !== null;
		return tools.canEdit || !EDITING.includes(id);
	}
</script>

<div class="back" role="presentation" onclick={onclose}></div>
<div class="keys" role="dialog" aria-label="Keys">
	<h2>Keys</h2>
	<dl>
		{#each IDS.filter(works) as id (id)}
			<dt><kbd>{KEYS[id].keys}</kbd></dt>
			<dd>{KEYS[id].what}</dd>
		{/each}
		<dt><kbd>Drag</kbd></dt>
		<dd>Turn · right-drag or Shift-drag pans · scroll zooms</dd>
		<dt><kbd>Double-click</kbd></dt>
		<dd>Orbit around that point</dd>
		<dt><kbd>Side bar</kbd></dt>
		<dd>
			Drag a handle to hide above or below · right-click to cut there · by intensity when coloured
			by it
		</dd>
		<dt><kbd>Timeline</kbd></dt>
		<dd>
			Click or drag to go to a moment of the scan{tools.canEdit
				? ' · drag an end in to cut it off'
				: ''}
		</dd>
		{#if tools.canEdit}
			<dt><kbd>Area</kbd></dt>
			<dd>Drag to draw · Alt takes away · right-drag turns</dd>
		{/if}
	</dl>
</div>

<style lang="scss">
	@use 'variables' as *;

	.back {
		position: fixed;
		inset: 0;
		background: rgba(0, 0, 0, 0.45);
		z-index: 30;
	}

	.keys {
		position: fixed;
		top: 50%;
		left: 50%;
		transform: translate(-50%, -50%);
		background: $panel;
		border: 1px solid $line;
		border-radius: 10px;
		padding: 16px 20px;
		z-index: 31;
		max-height: 85vh;
		overflow-y: auto;
	}

	dl {
		display: grid;
		grid-template-columns: auto 1fr;
		gap: 6px 14px;
		margin: 0;
	}

	dd {
		margin: 0;
	}

	kbd {
		font-family: $mono;
		font-size: 12px;
		background: $button;
		border: 1px solid $button-line;
		border-radius: 4px;
		padding: 1px 6px;
		white-space: nowrap;
	}
</style>
