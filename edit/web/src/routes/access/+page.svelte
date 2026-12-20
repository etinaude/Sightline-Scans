<script lang="ts">
	// Where someone lands who signed in but can't edit.
	import { account } from '#lib/account.svelte.ts';

	const CONTACT: string = import.meta.env.VITE_CONTACT_EMAIL ?? '';
</script>

<svelte:head><title>Editing access · Sightline Scans</title></svelte:head>

<main>
	<svg viewBox="0 0 24 24" aria-hidden="true">
		<rect x="5" y="10.5" width="14" height="10" rx="2" />
		<path d="M8.5 10.5V7.5a3.5 3.5 0 0 1 7 0v3" />
	</svg>
	<h1>Signing in is only for editing the scans</h1>
	<p>
		{#if account.denied}<strong>{account.denied}</strong> can't edit them.{/if}
		Everyone can view and download the scans without signing in.
	</p>
	<p>
		{#if CONTACT}
			To ask for editing access, email <a href="mailto:{CONTACT}">{CONTACT}</a>.
		{:else}
			To ask for editing access, contact the site's owner.
		{/if}
	</p>
	<a class="button" href="/">Back to the scans</a>
</main>

<style lang="scss">
	@use 'variables' as *;

	main {
		max-width: 460px;
		margin: 18vh auto 0;
		padding: 0 24px;
		text-align: center;
		color: $muted;
		line-height: 1.55;
	}

	svg {
		width: 40px;
		height: 40px;
		fill: none;
		stroke: $accent;
		stroke-width: 1.6;
		stroke-linecap: round;
	}

	h1 {
		color: $text;
		font-size: 21px;
		margin: 12px 0 14px;
	}

	strong {
		color: $text;
		font-weight: 600;
	}

	p a {
		color: $accent;
	}

	.button {
		margin-top: 12px;
	}
</style>
