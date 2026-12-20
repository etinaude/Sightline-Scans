<script lang="ts">
	// Also what the website shows for the editor's pages, which it doesn't have.
	import { page } from '$app/state';
</script>

<svelte:head><title>Not found · Sightline Scans</title></svelte:head>

<main>
	<p class="big">{page.status === 404 ? 'No such page' : 'Something went wrong'}</p>
	{#if page.error?.message && page.error.message !== 'Not Found'}
		<p>{page.error.message}</p>
	{/if}
	<p><a href="/">See all the scans</a></p>
</main>

<style lang="scss">
	@use 'variables' as *;

	main {
		max-width: 520px;
		margin: 15vh auto 0;
		padding: 0 24px;
		text-align: center;
		color: $muted;
		line-height: 1.5;
	}

	.big {
		font-size: 22px;
		color: $text;
	}

	a {
		color: $accent;
	}
</style>
