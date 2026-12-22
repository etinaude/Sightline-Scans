<script lang="ts">
	// A progress bar, with the task's whole log (kept scrolled to the end) or just its latest line.
	let { progress, log, message }: { progress: number; log?: string; message?: string } = $props();

	let percent = $derived(Math.round(progress * 100));
	let pre = $state<HTMLPreElement>();

	$effect(() => {
		if (pre && log !== undefined) pre.scrollTop = pre.scrollHeight;
	});
</script>

<div class="bar" role="progressbar" aria-label="Progress" aria-valuenow={percent}>
	<div style:width="{percent}%"></div>
</div>
{#if log !== undefined}
	<pre bind:this={pre}>{log}</pre>
{/if}
{#if message !== undefined}
	<p class="hint">{message}</p>
{/if}

<style lang="scss">
	@use 'variables' as *;

	.bar {
		height: 6px;
		background: $track;
		border-radius: 3px;
		overflow: hidden;

		div {
			height: 100%;
			background: $accent;
			transition: width 0.3s;
		}
	}

	pre {
		font: 12px/1.45 #{$mono};
		color: $muted;
		max-height: 220px;
		overflow-y: auto;
		white-space: pre-wrap;
		word-break: break-word;
		margin: 10px 0 0;
	}
</style>
