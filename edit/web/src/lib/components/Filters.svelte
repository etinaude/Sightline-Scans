<script lang="ts">
	// The Scans page's Filters button and the panel it opens: the tags the scans have (the types have
	// their own buttons on the page), each with how many scans it would leave. A menu under the
	// button; on a phone, a sheet at the bottom.
	import { browse } from '#lib/browse.svelte.ts';
	import Tag from '#lib/components/Tag.svelte';
	import { plural } from '#lib/format.ts';
	import { phone } from '#lib/phone.svelte.ts';
	import { knownTags, TAG_GROUPS } from '#lib/tags.ts';

	let {
		present,
		counts,
		found
	}: {
		present: readonly string[]; // the tags any of the scans has
		counts: Map<string, number>; // how many scans choosing each would show (scanlist.ts)
		found: number; // the scans shown now
	} = $props();

	let dialog = $state<HTMLDialogElement>();
	let button = $state<HTMLButtonElement>();
	let open = $state(false);

	// One chosen stays in the panel whatever the scans have, so it can be taken off here.
	let groups = $derived.by(() => {
		const tags = knownTags([...present, ...browse.filters]);
		return TAG_GROUPS.filter((g) => g.id !== 'type')
			.map((g) => ({ ...g, tags: tags.filter((t) => t.group === g.id) }))
			.filter((g) => g.tags.length);
	});

	function toggle() {
		if (open) dialog?.close();
		else {
			// The list stays in reach beside the menu, but not behind a phone's sheet.
			if (phone.on) dialog?.showModal();
			else dialog?.show();
			open = true;
		}
	}

	function away(e: PointerEvent) {
		const at = e.target as Node;
		if (!open || button?.contains(at)) return;
		// The sheet's backdrop is the dialog itself; all that's in it is in .body.
		if (at === dialog || !dialog?.contains(at)) dialog?.close();
	}
</script>

<svelte:window
	onpointerdown={away}
	onkeydown={(e) => {
		if (!open || e.key !== 'Escape') return;
		e.preventDefault();
		dialog?.close();
		button?.focus();
	}}
/>

{#if groups.length}
	<div class="filters">
		<button
			bind:this={button}
			type="button"
			class="open"
			class:on={browse.filters.length > 0}
			aria-expanded={open}
			aria-haspopup="dialog"
			onclick={toggle}
		>
			<svg viewBox="0 0 24 24" aria-hidden="true">
				<path d="M3 7h10M19 7h2M3 17h2M11 17h10" />
				<circle cx="16" cy="7" r="2.5" />
				<circle cx="8" cy="17" r="2.5" />
			</svg>
			Filters
			{#if browse.filters.length}<span class="n">{browse.filters.length}</span>{/if}
		</button>
		<dialog bind:this={dialog} aria-label="Filter by tag" onclose={() => (open = false)}>
			<div class="body">
				<div class="groups">
					{#each groups as g (g.id)}
						<h3>{g.label}</h3>
						<div class="tags" role="group" aria-label={g.label}>
							{#each g.tags as t (t.id)}
								{@const on = browse.tags.includes(t.id)}
								{@const count = counts.get(t.id) ?? 0}
								<Tag
									id={t.id}
									pressed={on}
									{count}
									disabled={!on && count === 0}
									onclick={() => browse.toggle(t.id)}
								/>
							{/each}
						</div>
					{/each}
				</div>
				<div class="foot">
					<button
						type="button"
						disabled={!browse.filters.length}
						onclick={() => browse.clearFilters()}
					>
						Clear
					</button>
					<button type="button" class="primary" onclick={() => dialog?.close()}>
						Show {plural(found, 'scan')}
					</button>
				</div>
			</div>
		</dialog>
	</div>
{/if}

<style lang="scss">
	@use 'variables' as *;
	@use 'mixins' as *;

	.filters {
		position: relative;
		flex: none;
	}

	.open {
		display: flex;
		align-items: center;
		gap: 7px;
		height: 36px; // as the types' beside it (TypeBar)
		padding: 0 14px 0 11px;
		border-radius: 18px;
		white-space: nowrap;

		svg {
			width: 18px;
			height: 18px;
			fill: none;
			stroke: currentColor;
			stroke-width: 2;
			stroke-linecap: round;
		}

		@include phone {
			height: 42px;
			border-radius: 21px;
		}
	}

	.n {
		min-width: 18px;
		padding: 1px 5px;
		border-radius: 9px;
		background: $accent;
		color: $accent-text;
		font-size: 12px;
		font-weight: 600;
		text-align: center;
	}

	dialog {
		@include popup-menu;
		position: absolute;
		top: calc(100% + 8px);
		left: 0;
		z-index: 2;
		width: min(560px, calc(100vw - 48px));
		margin: 0;
		padding: 0;
		border-radius: 12px;
		color: $text;

		@include phone {
			position: fixed;
			inset: auto 0 0;
			width: 100%;
			max-width: none;
			border-width: 1px 0 0;
			border-radius: 18px 18px 0 0;
		}

		&::backdrop {
			background: rgba(0, 0, 0, 0.55);
		}
	}

	.body {
		display: flex;
		flex-direction: column;
		max-height: min(560px, calc(100dvh - 180px));

		@include phone {
			max-height: 80dvh;
		}
	}

	.groups {
		overflow-y: auto;
		overscroll-behavior: contain;
		padding: 2px 16px 16px;
	}

	.tags {
		display: flex;
		flex-wrap: wrap;
		gap: 6px;

		@include phone {
			gap: 8px;
		}
	}

	.foot {
		display: flex;
		justify-content: space-between;
		gap: 10px;
		padding: 10px 16px;
		border-top: 1px solid $line;

		@include phone {
			padding-bottom: calc(10px + env(safe-area-inset-bottom));

			.primary {
				flex: 1;
			}
		}
	}
</style>
