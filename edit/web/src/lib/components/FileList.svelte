<script lang="ts">
	// The files to merge: drop them, and drag to reorder, or press a number to move its file up (the
	// first sets the merged map's frame).
	import { tick } from 'svelte';
	import { CLOUD_TYPES, EXTENSIONS, takeFiles, withPaths } from '#lib/files.ts';
	import { fmtSize } from '#lib/format.ts';
	import { session } from '#lib/session.svelte.ts';

	const TYPE = 'text/x-scan-id';

	let picker: HTMLInputElement;
	let dragging = $state<string | null>(null);
	let target = $state<{ id: string; after: boolean } | null>(null);

	let usable = $derived(session.files.filter((f) => f.status !== 'error').length);

	const ours = (e: DragEvent) => [...(e.dataTransfer?.types ?? [])].includes(TYPE);

	function dragOver(e: DragEvent & { currentTarget: HTMLElement }, id: string) {
		if (!ours(e)) return;
		e.preventDefault();
		const r = e.currentTarget.getBoundingClientRect();
		target = { id, after: e.clientY > r.top + r.height / 2 };
	}

	function drop(e: DragEvent, index: number) {
		const id = e.dataTransfer?.getData(TYPE);
		if (!id) return;
		e.preventDefault();
		e.stopPropagation();
		const next = session.files[index + 1];
		const before = target?.after ? (next ? next.id : null) : session.files[index].id;
		session.moveFile(id, before);
		dragging = target = null;
	}

	async function moveUp(button: HTMLButtonElement, index: number) {
		if (index === 0) return;
		session.moveFile(session.files[index].id, session.files[index - 1].id);
		await tick();
		button.focus(); // moving in the page can lose it
	}
</script>

<button class="dropzone" disabled={session.busy} onclick={() => picker.click()}>
	<strong>Drop scan files or session folders</strong>
	<span>{CLOUD_TYPES}, or click to choose files</span>
</button>
<input
	bind:this={picker}
	type="file"
	multiple
	accept={[...EXTENSIONS, '.csv'].join(',')}
	hidden
	onchange={(e) =>
		session.addFiles(
			withPaths(takeFiles(e.currentTarget).map((file) => ({ file, label: file.name })))
		)}
/>

<ol>
	{#each session.files as f, i (f.id)}
		<li
			draggable={!session.busy}
			class:dragging={dragging === f.id}
			class:drop-before={target?.id === f.id && target?.after === false}
			class:drop-after={target?.id === f.id && target?.after === true}
			ondragstart={(e) => {
				e.dataTransfer?.setData(TYPE, f.id);
				if (e.dataTransfer) e.dataTransfer.effectAllowed = 'move';
				dragging = f.id;
			}}
			ondragend={() => (dragging = target = null)}
			ondragover={(e) => dragOver(e, f.id)}
			ondragleave={() => {
				if (target?.id === f.id) target = null;
			}}
			ondrop={(e) => drop(e, i)}
		>
			<button
				class="small num"
				class:first={i === 0}
				title={i ? 'Move up' : undefined}
				aria-label="{i + 1}. {f.label}: move up"
				aria-disabled={i === 0}
				disabled={session.busy}
				onclick={(e) => moveUp(e.currentTarget, i)}
			>
				<span class="n">{i + 1}</span>
				<span class="up">↑</span>
			</button>
			<span class="name" title={f.label}>{f.label}</span>
			<span
				class="size"
				title={f.path ? `With ${f.path.name}: the view shows where the scanner went` : undefined}
			>
				{f.status === 'error' ? '' : fmtSize(f.size)}{f.path && f.status !== 'error'
					? ' · path'
					: ''}
			</span>
			<button
				class="small"
				title="Remove"
				aria-label="Remove {f.label}"
				disabled={session.busy}
				onclick={() => session.removeFile(f)}
			>
				×
			</button>
			{#if f.status === 'queued' || f.status === 'uploading'}
				<div class="upbar"><div style:width="{Math.round(f.progress * 100)}%"></div></div>
			{/if}
			{#if f.status === 'error'}
				<span class="msg">{f.msg}</span>
			{/if}
		</li>
	{/each}
</ol>
{#if usable >= 2}
	<p class="hint">Drag to reorder: the map keeps the first file's position.</p>
{/if}

<style lang="scss">
	@use 'variables' as *;

	.dropzone {
		border: 2px dashed $add-line;
		border-radius: 10px;
		padding: 18px 12px;
		width: 100%;
		background: none;
		display: flex;
		flex-direction: column;
		align-items: center;
		gap: 4px;

		&:hover:not(:disabled) {
			background: none;
			border-color: $accent;
		}

		span {
			color: $muted;
			font-size: 13px;
		}
	}

	ol {
		list-style: none;
		padding: 0;
		margin: 10px 0 0;
	}

	li {
		display: grid;
		grid-template-columns: 18px 1fr auto auto;
		align-items: center;
		gap: 8px;
		padding: 6px 8px;
		border: 1px solid $line;
		border-radius: $radius;
		margin-bottom: 6px;
		background: $item;
		cursor: grab;

		&.dragging {
			opacity: 0.4;
		}

		&.drop-before {
			box-shadow: 0 -2px 0 $accent;
		}

		&.drop-after {
			box-shadow: 0 2px 0 $accent;
		}
	}

	// The file's place; an arrow while pointed at, if pressing it can move the file up.
	.num {
		padding: 0;
		font-size: 12px;
		text-align: right;

		&:disabled {
			opacity: 1;
		}

		&.first {
			cursor: inherit;
		}

		.up {
			display: none;
		}

		&:not(.first):enabled:is(:hover, :focus-visible) {
			.n {
				display: none;
			}

			.up {
				display: inline;
			}
		}
	}

	.name {
		overflow: hidden;
		text-overflow: ellipsis;
		white-space: nowrap;
	}

	.size {
		color: $muted;
		font-size: 12px;
	}

	.upbar {
		grid-column: 2 / 5;
		height: 3px;
		background: $track;
		border-radius: 2px;
		overflow: hidden;

		div {
			height: 100%;
			background: $accent;
		}
	}

	.msg {
		grid-column: 2 / 5;
		color: $error;
		font-size: 12px;
	}
</style>
