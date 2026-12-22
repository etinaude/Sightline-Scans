<script lang="ts">
	// An error box: what went wrong, and the server's explanation.
	let {
		title,
		text,
		small = false,
		scroll = false
	}: { title: string; text: string; small?: boolean; scroll?: boolean } = $props();

	let box = $state<HTMLDivElement>();

	$effect(() => {
		if (scroll && box && (title || text))
			box.scrollIntoView({ block: 'nearest', behavior: 'smooth' });
	});
</script>

<div class="alert" class:small bind:this={box} role="alert">
	{#if small}
		<h3>{title}</h3>
	{:else}
		<h2>{title}</h2>
	{/if}
	<p>{text}</p>
</div>

<style lang="scss">
	@use 'variables' as *;

	.alert {
		background: $error-t;
		border: 1px solid $error;
		border-radius: $radius;
		padding: 12px;
		margin: 4px 0 12px;

		h2,
		h3 {
			color: $error;
		}

		h3 {
			font-size: 14px;
			margin: 0 0 4px;
		}

		p {
			white-space: pre-wrap;
			line-height: 1.5;
			margin: 0;
		}

		&.small {
			padding: 10px 12px;
			margin: 4px 0 8px;

			p {
				line-height: 1.45;
				font-size: 13px;
			}
		}
	}
</style>
