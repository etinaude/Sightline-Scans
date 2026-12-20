<script lang="ts">
	// A new scan: drop scan files, merge them on the server, then finish the map and save it.
	import { onDestroy, onMount, untrack } from 'svelte';
	import Alert from '#lib/components/Alert.svelte';
	import FileList from '#lib/components/FileList.svelte';
	import Finish from '#lib/components/Finish.svelte';
	import Panel from '#lib/components/Panel.svelte';
	import Progress from '#lib/components/Progress.svelte';
	import Result from '#lib/components/Result.svelte';
	import Tools from '#lib/components/Tools.svelte';
	import ViewControls from '#lib/components/ViewControls.svelte';
	import Viewport from '#lib/components/Viewport.svelte';
	import { filesFromDrop } from '#lib/files.ts';
	import { configured } from '#lib/firebase.ts';
	import { savedId } from '#lib/library.svelte.ts';
	import { session } from '#lib/session.svelte.ts';
	import { NO_PUBLISHING, openedTab, tabFromUrl, type TabIdT, type TabT } from '#lib/tabs.ts';
	import { pointsAndSize, view } from '#lib/view.svelte.ts';

	let panelHidden = $state(false);
	let panelWidth = $state(0);
	let dragDepth = $state(0); // files are being dragged over the window while above 0
	let tab = $state<TabIdT>(tabFromUrl('edit', ['view', 'edit']));

	let saved = $derived(session.job.saved ? savedId(session.job.saved.dir) : null);
	let tabs = $derived<TabT[]>([
		{
			id: 'view',
			label: 'View',
			disabled: !view.header,
			title: view.header ? undefined : 'Merge some scans first'
		},
		{
			id: 'info',
			label: 'Info',
			href: saved ? `/local/${saved}#tab=info` : undefined,
			disabled: !saved,
			title: saved ? undefined : 'Save the scan first (Edit)'
		},
		{ id: 'edit', label: 'Edit' },
		{
			id: 'publish',
			label: 'Publish',
			href: saved ? `/publish/${saved}` : undefined,
			disabled: !configured || !saved,
			title: !configured ? NO_PUBLISHING : saved ? undefined : 'Save the scan first (Edit)'
		}
	]);
	let shownTab = $derived(tab === 'view' && !view.header ? 'edit' : tab);

	$effect(() => {
		const t = shownTab;
		untrack(() => openedTab(t, 'edit'));
	});

	onMount(() => {
		session.leaveEdit(); // coming from editing a library scan: that's not this page's
		session.onScreen = true;
		session.restore();
	});
	onDestroy(() => (session.onScreen = false));

	const hasFiles = (e: DragEvent) => [...(e.dataTransfer?.types ?? [])].includes('Files');

	async function drop(e: DragEvent) {
		if (!hasFiles(e)) return;
		e.preventDefault();
		dragDepth = 0;
		if (session.busy || !e.dataTransfer) return;
		panelHidden = false;
		session.addFiles(await filesFromDrop(e.dataTransfer));
	}
</script>

<svelte:head><title>New scan · Sightline Scans</title></svelte:head>

<svelte:window
	ondragenter={(e) => {
		if (!hasFiles(e)) return;
		e.preventDefault();
		dragDepth++;
	}}
	ondragleave={(e) => {
		if (hasFiles(e)) dragDepth = Math.max(0, dragDepth - 1);
	}}
	ondragover={(e) => {
		if (!hasFiles(e)) return;
		e.preventDefault();
		if (e.dataTransfer) e.dataTransfer.dropEffect = session.busy ? 'none' : 'copy';
	}}
	ondrop={drop}
/>

<Viewport
	inset={panelWidth}
	onerror={(t, x) => session.setError(t, x)}
	ontogglepanel={() => (panelHidden = !panelHidden)}
>
	<div class="placeholder" class:full={panelHidden}>
		<p class="big">
			{view.unsupported ? "This browser can't show 3D (WebGL)" : 'Drop scan files here'}
		</p>
	</div>
</Viewport>

{#if dragDepth > 0}
	<div class="drop-overlay"><p>Drop to add</p></div>
{/if}

<Panel bind:hidden={panelHidden} bind:width={panelWidth} {tabs} bind:tab>
	<section class="first">
		<h1>New scan</h1>
	</section>

	{#if shownTab === 'edit'}
		<section class="files">
			<FileList />
			<details>
				<summary>Settings</summary>
				<label title="How much of each map must overlap the others">
					Minimum overlap
					<span>
						<input
							type="number"
							min="0"
							max="100"
							step="1"
							bind:value={session.settings.minOverlap}
						/>
						%
					</span>
				</label>
				<label title="Detail used to line the maps up; auto picks 5–25 cm from the maps">
					Registration voxel
					<span>
						<input
							type="number"
							min="0"
							step="0.01"
							placeholder="auto"
							bind:value={session.settings.voxel}
						/>
						m
					</span>
				</label>
				<label title="Points closer than this are thinned out; 0 keeps them all">
					Output point spacing
					<span>
						<input type="number" min="0" step="0.005" bind:value={session.settings.resolution} />
						m
					</span>
				</label>
			</details>
			<div class="buttons">
				<button
					class="primary"
					disabled={session.busy || session.pending || session.ready === 0}
					onclick={() => session.runMerge()}
				>
					{session.runLabel}
				</button>
				{#if session.busy}
					<button onclick={() => session.cancel()}>Cancel</button>
				{/if}
				<button
					disabled={session.busy || session.files.length === 0}
					onclick={() => session.clear()}
				>
					Clear
				</button>
			</div>
		</section>

		{#if session.progressShown}
			<section>
				<Progress progress={session.mergeBar} log={session.log} />
			</section>
		{/if}
		{#if session.error}
			<Alert title={session.error.title} text={session.error.text} scroll />
		{/if}
		{#if session.resultShown && session.job.result}
			<Result result={session.job.result} />
		{/if}
		{#if session.stage}
			<Finish stage={session.stage} />
		{/if}
	{:else if view.header}
		<ViewControls header={view.header} />
		<Tools />
		<p class="hint">{pointsAndSize(view.header.total, view.header)}</p>
	{/if}
</Panel>

<style lang="scss">
	@use 'variables' as *;

	.placeholder {
		position: fixed;
		inset: 0 0 0 $panel-width;
		display: flex;
		flex-direction: column;
		align-items: center;
		justify-content: center;
		text-align: center;
		color: $muted;
		pointer-events: none;
		line-height: 1.5;

		&.full {
			left: 0;
		}

		.big {
			font-size: 26px;
			color: $text;
			margin: 0 0 8px;
		}
	}

	.drop-overlay {
		position: fixed;
		inset: 12px;
		border: 3px dashed $accent;
		border-radius: 14px;
		background: $accent-t;
		display: flex;
		align-items: center;
		justify-content: center;
		z-index: 20;
		pointer-events: none;

		p {
			font-size: 28px;
		}
	}

	section.first {
		padding: 0;
	}

	section.files {
		border-top: 0;
	}

	details {
		margin-top: 10px;

		summary {
			cursor: pointer;
			color: $muted;
		}

		label {
			display: flex;
			justify-content: space-between;
			align-items: center;
			margin-top: 10px;
		}
	}
</style>
