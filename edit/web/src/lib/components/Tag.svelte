<script lang="ts">
	// One of the Info tab's tags, coloured by its group. A toggle when `onclick` is given; `small` is
	// for the Scans page's cards, `count` the scans choosing it would show, and `remove` a chosen one
	// with a × that takes it away.
	import { TAG_BY_ID } from '#lib/info.ts';

	let {
		id,
		pressed = false,
		disabled = false,
		small = false,
		remove = false,
		count,
		title,
		onclick
	}: {
		id: string;
		pressed?: boolean;
		disabled?: boolean;
		small?: boolean;
		remove?: boolean;
		count?: number;
		title?: string; // in place of what the tag means
		onclick?: () => void;
	} = $props();

	let tag = $derived(TAG_BY_ID.get(id));
	let size = $derived(small ? 14 : 17);
</script>

{#snippet face(icon: string, label: string)}
	<svg
		viewBox="0 0 24 24"
		width={size}
		height={size}
		fill="none"
		stroke="currentColor"
		stroke-width="1.8"
		stroke-linecap="round"
		stroke-linejoin="round"
		aria-hidden="true"
	>
		<path d={icon} />
	</svg>
	{label}
	{#if count !== undefined}<span class="count">{count}</span>{/if}
	{#if remove}<span class="x" aria-hidden="true">×</span>{/if}
{/snippet}

{#if tag && onclick}
	<button
		type="button"
		class="tag {tag.group}"
		class:on={pressed || remove}
		class:small
		aria-pressed={remove || small ? undefined : pressed}
		aria-label={remove ? `Remove ${tag.label}` : undefined}
		{disabled}
		title={title ?? tag.tip}
		{onclick}
	>
		{@render face(tag.icon, tag.label)}
	</button>
{:else if tag}
	<span class="tag on {tag.group}" class:small title={title ?? tag.tip}>
		{@render face(tag.icon, tag.label)}
	</span>
{/if}

<style lang="scss">
	@use 'variables' as *;
	@use 'mixins' as *;

	.type {
		--c: #{$accent};
	}

	.place {
		--c: #f0a6c8;
	}

	.built {
		--c: #ffb38a;
	}

	.outside {
		--c: #b5d96a;
	}

	.cave {
		--c: #c3a6ff;
	}

	.hazard {
		--c: #{$warn};
	}

	.access {
		--c: #8fb4ff;
	}

	.good {
		--c: #{$ok};
	}

	.tag {
		display: inline-flex;
		align-items: center;
		gap: 5px;
		font: inherit;
		font-size: 12.5px;
		line-height: 1.2;
		white-space: nowrap;
		padding: 4px 9px 4px 6px;
		border-radius: 14px;
		border: 1px solid $button-line;
		background: $button;
		color: $muted;

		svg {
			flex: none;
		}

		&.on {
			color: $text;
			border-color: color-mix(in srgb, var(--c) 55%, transparent);
			background: color-mix(in srgb, var(--c) 13%, transparent);

			svg {
				color: var(--c);
			}
		}

		&.small {
			gap: 4px;
			font-size: 11.5px;
			padding: 2px 7px 2px 5px;
			color: $text;
			border-color: transparent;
			background: $track;

			svg {
				color: var(--c);
			}
		}
	}

	button.tag {
		cursor: pointer;

		@include phone {
			padding: 4px 13px 4px 10px;
			border-radius: 21px;
			font-size: 14px;
		}

		&:hover:not(:disabled) {
			color: $text;
			background: $button-l;
		}

		&.on:hover:not(:disabled) {
			background: color-mix(in srgb, var(--c) 22%, transparent);
		}
	}

	.count {
		color: $muted;
		font-variant-numeric: tabular-nums;
	}

	.x {
		margin-right: -2px;
		font-size: 15px;
		line-height: 1;
		color: $muted;
	}
</style>
