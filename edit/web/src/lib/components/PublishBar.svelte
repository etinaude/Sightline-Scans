<script module lang="ts">
	export { upArrow };
</script>

<script lang="ts">
	// A scan on this computer's panel footer, on every tab: Publish, which opens the Publish page
	// (the spacing is chosen there); or, when it's published and only its Info has changed since,
	// putting the Info online without uploading its points again.
	import { message } from '#lib/api.ts';
	import { drafts, onlineBehind, updateOnline } from '#lib/info.svelte.ts';
	import type { CloudScanT, ScanDetailT } from '#lib/types/types.ts';

	let { detail, published }: { detail: ScanDetailT; published?: CloudScanT } = $props();

	let busy = $state(false);
	let error = $state<string | null>(null);

	let stale = $derived(onlineBehind(published, detail));

	async function putOnline() {
		if (!published) return;
		busy = true;
		error = null;
		try {
			// A change made just now, such as hiding the location, goes too.
			await drafts.flush(detail.id);
			if (drafts.dirty(detail.id)) throw new Error('the Info isn’t saved (its tab says why).');
			await updateOnline(published, detail.id, detail);
		} catch (err) {
			error = `Not updated online: ${message(err)}`;
		} finally {
			busy = false;
		}
	}
</script>

{#snippet upArrow()}
	<svg viewBox="0 0 24 24" width="18" height="18" aria-hidden="true">
		<path d="M12 16V4M7 9l5-5 5 5M5 20h14" />
	</svg>
{/snippet}

{#if stale}
	<div class="row">
		<button class="primary" disabled={busy} onclick={putOnline}>
			{@render upArrow()}
			<span>{busy ? 'Updating online…' : 'Update online info'}</span>
		</button>
		<a class="button" href="/publish/{detail.id}" title="Publish its points again">Publish…</a>
	</div>
{:else}
	<a class="primary button" href="/publish/{detail.id}">
		{@render upArrow()}
		<span>{published ? 'Publish again' : 'Publish'}</span>
		{#if published}
			<span class="size">{published.public ? 'online' : 'online, hidden'}</span>
		{/if}
	</a>
{/if}
{#if error}<p class="error" role="alert">{error}</p>{/if}

<style lang="scss">
	@use 'mixins' as *;

	.primary {
		@include footer-button;
		text-decoration: none;
	}

	// The main button, and a plain one beside it.
	.row {
		display: flex;
		gap: 8px;

		.primary {
			flex: 1;
			min-width: 0;
		}

		.button {
			display: grid;
			place-items: center;
			text-decoration: none;
		}
	}

	.error {
		@include footer-error;
	}
</style>
