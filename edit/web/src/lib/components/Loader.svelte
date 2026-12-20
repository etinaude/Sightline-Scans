<script lang="ts">
	// The logo sweeping its beams round (static/loader.svg, as app.html shows before the app
	// starts), with what's loading under it.
	let { text, size = 72 }: { text?: string; size?: number } = $props();
</script>

<div class="loader">
	<img src="/loader.svg" alt="" width={size} height={size} />
	{#if text}<p>{text}</p>{/if}
</div>

<style lang="scss">
	@use 'variables' as *;

	.loader {
		display: flex;
		flex-direction: column;
		align-items: center;
		gap: 14px;
		color: $muted;

		p {
			margin: 0;
		}
	}
</style>
