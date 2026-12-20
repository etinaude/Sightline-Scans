<script lang="ts">
	// One scan in the Scans page's lists. Its children (the owner's actions) go below it.
	import type { Snippet } from 'svelte';
	import Tag from '#lib/components/Tag.svelte';
	import { isType, knownTags, TAG_BY_ID } from '#lib/info.ts';

	let {
		href,
		thumb,
		sharp = null,
		photo = false,
		first = false,
		placeholder = '',
		name,
		title,
		when,
		whenTitle,
		facts = [],
		badges = [],
		tags = [],
		ontag,
		flag,
		problem,
		foot = true,
		plus = false,
		children
	}: {
		href?: string;
		thumb?: string | null;
		sharp?: string | null; // a sharper copy of thumb, shown over it once loaded
		photo?: boolean; // thumb is a photo (the cover), which fills the card, not the view from above
		first?: boolean; // among the first cards, seen without scrolling: its picture is asked for first
		placeholder?: string; // in place of the picture while there's none
		name: string;
		title?: string;
		when: string;
		whenTitle?: string; // the time too, when `when` is only the day
		facts?: string[];
		badges?: string[];
		tags?: string[]; // the Info tab's
		ontag?: (id: string) => void; // a tag pressed (else they're only shown)
		flag?: string | null; // a badge that stands out (Hidden)
		problem?: string | null;
		foot?: boolean; // whether to show children, below the card
		plus?: boolean; // the card for making a new scan: a plus for its picture
		children?: Snippet;
	} = $props();

	const MOST_TAGS = 3; // named on the card; the rest are counted

	let type = $derived(TAG_BY_ID.get(tags.find(isType) ?? ''));
	let known = $derived(knownTags(tags).filter((t) => !isType(t.id)));
	// One more is named rather than counted: "+1" takes as much room.
	let named = $derived(known.length <= MOST_TAGS + 1 ? known : known.slice(0, MOST_TAGS));
	let rest = $derived(known.slice(named.length));
	let sharpLoaded = $state(false);
	let alt = $derived(photo ? name : `${name} from above`);
</script>

<li class:plus>
	<!-- The link is the name, stretched over the card, so the tags on it can be buttons of their own. -->
	<div class="card">
		<div class="thumb">
			{#if plus}
				<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M12 5v14M5 12h14" /></svg>
			{:else if thumb}
				<!-- Later cards' pictures wait until scrolled near, so the first come sooner. -->
				<img
					src={thumb}
					{alt}
					class:photo
					loading={first ? 'eager' : 'lazy'}
					fetchpriority={first ? 'high' : 'auto'}
					decoding="async"
				/>
				{#if sharp}
					<img
						src={sharp}
						alt=""
						class="sharp"
						class:photo
						class:loaded={sharpLoaded}
						loading="lazy"
						decoding="async"
						onload={() => (sharpLoaded = true)}
					/>
				{/if}
			{:else}
				<span>{placeholder}</span>
			{/if}
			{#if type}
				<p class="type">
					<svg viewBox="0 0 24 24" aria-hidden="true"><path d={type.icon} /></svg>{type.label}
				</p>
			{/if}
		</div>
		<div class="text">
			<h3 {title}>
				{#if href}<a class="open" {href}>{name}</a>{:else}{name}{/if}
			</h3>
			<p class="when" title={whenTitle}>{when}</p>
			{#if facts.length}
				<p class="facts">
					{#each facts as f (f)}<span>{f}</span>{/each}
				</p>
			{/if}
			{#if badges.length || flag}
				<p class="badges">
					{#if flag}<span class="badge flag">{flag}</span>{/if}
					{#each badges as b (b)}<span class="badge">{b}</span>{/each}
				</p>
			{/if}
			{#if known.length}
				<p class="tags">
					{#each named as t (t.id)}
						<Tag
							id={t.id}
							small
							title={ontag ? `${t.tip}. Show only these` : undefined}
							onclick={ontag && (() => ontag(t.id))}
						/>
					{/each}
					{#if rest.length}
						<span class="more" title={rest.map((t) => t.label).join(', ')}>+{rest.length}</span>
					{/if}
				</p>
			{/if}
			{#if problem}<p class="problem">{problem}</p>{/if}
		</div>
	</div>
	{#if children && foot}<div class="foot">{@render children()}</div>{/if}
</li>

<style lang="scss">
	@use 'variables' as *;
	@use 'mixins' as *;

	li {
		display: flex;
		flex-direction: column;
		background: $item;
		border: 1px solid $line;
		border-radius: 12px;
		overflow: hidden;
		transition:
			border-color 0.15s,
			transform 0.15s,
			box-shadow 0.15s;

		&:has(.open:hover) {
			border-color: $button-line;
			transform: translateY(-2px);
			box-shadow: 0 10px 28px rgba(0, 0, 0, 0.4);
		}

		@media (prefers-reduced-motion: reduce) {
			transition: none;

			&:has(.open:hover) {
				transform: none;
			}
		}

		&.plus {
			background: transparent;
			border: 1.5px dashed #4a5464;

			.thumb {
				background: transparent;
			}

			.thumb svg {
				width: 44px;
				height: 44px;
				fill: none;
				stroke: $muted;
				stroke-width: 1.5;
				stroke-linecap: round;
				transition: stroke 0.15s;
			}

			&:has(.open:hover) {
				border-color: $accent;

				.thumb svg {
					stroke: $accent;
				}
			}
		}
	}

	.card {
		position: relative;
		display: flex;
		flex-direction: column;
		flex: 1;

		&:has(.open:hover) .text {
			background: $button;
		}
	}

	.open {
		color: inherit;
		text-decoration: none;

		&::after {
			content: '';
			position: absolute;
			inset: 0;
		}

		&:focus-visible {
			outline: none;

			&::after {
				border-radius: 12px;
				@include focus-ring(-2px);
			}
		}
	}

	// Over the picture, so the list can be read by it.
	.type {
		position: absolute;
		top: 8px;
		left: 8px;
		display: flex;
		align-items: center;
		gap: 5px;
		margin: 0;
		padding: 3px 9px 3px 7px;
		border-radius: 13px;
		background: rgba(13, 16, 20, 0.82);
		color: $text;
		font-size: 12px;

		svg {
			width: 15px;
			height: 15px;
			fill: none;
			stroke: $accent;
			stroke-width: 1.8;
			stroke-linecap: round;
			stroke-linejoin: round;
		}
	}

	.thumb {
		position: relative;
		aspect-ratio: 16 / 10;
		overflow: hidden; // else a square picture's own height overrides the ratio
		background: $field;
		display: flex;
		align-items: center;
		justify-content: center;
		color: $muted;
		font-size: 12.5px;

		img {
			width: 100%;
			height: 100%;
			object-fit: contain;

			&.photo {
				object-fit: cover;
			}

			&.sharp {
				position: absolute;
				inset: 0;
				opacity: 0;
				transition: opacity 0.2s;

				&.loaded {
					opacity: 1;
				}
			}
		}
	}

	.text {
		flex: 1;
		padding: 12px 14px 14px;
		transition: background 0.15s;

		h3 {
			margin: 0;
			font-size: 15.5px;
			font-weight: 600;
			letter-spacing: -0.01em;
			color: $text;
			overflow: hidden;
			text-overflow: ellipsis;
			white-space: nowrap;
		}

		p {
			margin: 3px 0 0;
			font-size: 12.5px;
		}
	}

	.when,
	.facts {
		color: $muted;
	}

	// Each whole on its line.
	.facts {
		display: flex;
		flex-wrap: wrap;
		gap: 2px 12px;

		span {
			white-space: nowrap;
		}
	}

	.badges {
		display: flex;
		flex-wrap: wrap;
		gap: 4px;
		margin-top: 8px !important;

		&:empty {
			display: none;
		}
	}

	.badge {
		background: $track;
		border-radius: 4px;
		padding: 1px 6px;
		font-size: 11.5px;

		&.flag {
			background: transparent;
			border: 1px solid $warn;
			color: $warn;
			padding: 0 5px;
		}
	}

	.tags {
		display: flex;
		flex-wrap: wrap;
		align-items: center;
		gap: 5px;
		margin-top: 8px !important;

		// Above the card's link, but only they: between them, it's still the link.
		:global(button) {
			position: relative;
			z-index: 1;
		}
	}

	.more {
		color: $muted;
		font-size: 11.5px;
	}

	.problem {
		color: $warn;
	}

	.foot {
		display: flex;
		align-items: center;
		gap: 8px;
		padding: 8px 12px;
		border-top: 1px solid $line;
		font-size: 12.5px;
	}
</style>
