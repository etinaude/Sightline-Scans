<script lang="ts">
	// A scan on this computer's name (its place's, else as saved), whether it has changes not saved
	// or not yet online, then what it is and when, for the panel's heading.
	import { cloud } from '#lib/cloud.svelte.ts';
	import { configured } from '#lib/firebase.ts';
	import { drafts, onlineMatches } from '#lib/info.svelte.ts';
	import { KIND_LABEL, when } from '#lib/library.svelte.ts';
	import { session } from '#lib/session.svelte.ts';
	import type { ScanDetailT } from '#lib/types/types.ts';

	let { detail }: { detail: ScanDetailT | null } = $props();

	// What isn't saved: the Info tab's changes, or an edit not yet saved as a new scan.
	let unsaved = $derived(
		detail
			? [
					drafts.dirty(detail.id) && 'the Info',
					session.source?.id === detail.id && !session.job.saved && session.changed && 'the edit'
				].filter(Boolean)
			: []
	);
	let published = $derived(detail && configured ? cloud.fromSource(detail.folder) : undefined);
	let unpublished = $derived(Boolean(detail && published && !onlineMatches(published, detail)));
</script>

<div class="title">
	<h1 title={detail?.folder}>{detail?.name ?? 'Scan'}</h1>
	{#if unsaved.length}
		<span class="badge unsaved" title="Not saved: {unsaved.join(' and ')}">Unsaved</span>
	{/if}
	{#if unpublished}
		<span class="badge unpublished" title="Saved here, but the online copy shows older info">
			Unpublished
		</span>
	{/if}
</div>
{#if detail}
	<p class="hint">{[KIND_LABEL[detail.kind], when(detail)].filter(Boolean).join(' · ')}</p>
	{#if detail.problem}<p class="problem">{detail.problem}</p>{/if}
{/if}

<style lang="scss">
	@use 'variables' as *;

	.title {
		display: flex;
		align-items: center;
		gap: 8px;

		h1 {
			min-width: 0;
		}
	}

	.badge {
		flex: none;
		font-size: 11.5px;
		padding: 1px 7px;
		border: 1px solid currentColor;
		border-radius: 999px;
	}

	.unsaved {
		color: $warn;
	}

	.unpublished {
		color: $accent;
	}

	.problem {
		color: $warn;
		margin: 6px 0 0;
	}
</style>
