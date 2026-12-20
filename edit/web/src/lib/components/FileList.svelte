<script lang="ts">
	// The files to merge: drop them, and drag to reorder (the first sets the merged map's frame).
	import { EXTENSIONS, fmtSize, withPaths } from '#lib/files.ts';
	import { session } from '#lib/session.svelte.ts';

	const TYPE = 'text/x-scan-id';

	let picker: HTMLInputElement;
	let dragging = $state<string | null>(null);
	let target = $state<{ id: string; after: boolean } | null>(null);

	let usable = $derived(session.files.filter((f) => f.status !== 'error').length);

	const ours = (e: DragEvent) => [...(e.dataTransfer?.types ?? [])].includes(TYPE);

	function pick() {
		session.addFiles(
			withPaths([...(picker.files ?? [])].map((file) => ({ file, label: file.name })))
		);
		picker.value = '';
	}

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
</script>

<div
	class="dropzone"
	role="button"
	tabindex="0"
	onclick={() => picker.click()}
	onkeydown={(e) => {
		if (e.key === 'Enter' || e.key === ' ') {
			e.preventDefault();
			picker.click();
		}
	}}
>
	<strong>Drop scan files or session folders</strong>
	<span>PCD, PLY, XYZ or PTS, or click to choose files</span>
</div>
<input
	bind:this={picker}
	type="file"
	multiple
	accept={[...EXTENSIONS, '.csv'].join(',')}
	hidden
	onchange={pick}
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
			<span class="num">{i + 1}</span>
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
				class="remove"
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
		border: 2px dashed #46505e;
		border-radius: 10px;
		padding: 18px 12px;
		text-align: center;
		cursor: pointer;
		display: flex;
		flex-direction: column;
		gap: 4px;

		&:hover {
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

	.num {
		color: $muted;
		font-size: 12px;
		text-align: right;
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

	.remove {
		padding: 0 7px;
		background: transparent;
		border: 0;
		color: $muted;
		font-size: 16px;

		&:hover:not(:disabled) {
			color: $text;
			background: transparent;
		}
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
