<script lang="ts">
	import '@fontsource-variable/geist';
	import '@fontsource-variable/geist-mono';
	import '#lib/styles/app.scss';
	import { onMount, type Snippet } from 'svelte';
	import { account } from '#lib/account.svelte.ts';
	import Account from '#lib/components/Account.svelte';
	import { EDITOR } from '#lib/mode.ts';
	import { phone } from '#lib/phone.svelte.ts';

	let { children }: { children: Snippet } = $props();

	$effect.pre(() => {
		document.documentElement.classList.toggle('mobile', phone.on);
	});

	onMount(() => {
		document.getElementById('boot')?.remove(); // app.html's loading logo gives way to the app
		account.start();
	});
</script>

<svelte:head>
	<!-- The website installs as a phone app, full screen on iPhones (the phone layout keeps clear of
	     the notch); the editor doesn't. -->
	{#if !EDITOR}
		<link rel="manifest" href="/manifest.webmanifest" />
		<link rel="apple-touch-icon" href="/apple-touch-icon.png" />
		<meta name="apple-mobile-web-app-capable" content="yes" />
		<meta name="apple-mobile-web-app-status-bar-style" content="black-translucent" />
		<meta name="apple-mobile-web-app-title" content="Sightline" />
	{/if}
</svelte:head>

{@render children()}
<!-- Signing in is only for changing scans, which phones don't. -->
{#if !phone.on}<Account />{/if}
