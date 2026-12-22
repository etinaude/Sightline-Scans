<script lang="ts">
	// The map pages' side panel: the way home, the scan's name over its tabs (it's the same
	// whichever is open), the page's sections and a footer.
	import { onMount, type Snippet } from 'svelte';
	import { tip } from '#lib/keys.ts';
	import { phone } from '#lib/phone.svelte.ts';
	import type { TabIdT, TabT } from '#lib/tabs.ts';
	import { tools } from '#lib/tools.svelte.ts';

	let {
		hidden = $bindable(false),
		width = $bindable(0),
		tabs = [],
		tab = $bindable('view'),
		heading,
		children,
		footer
	}: {
		hidden?: boolean;
		width?: number;
		tabs?: TabT[]; // none: no tab bar (visitors, signed out)
		tab?: TabIdT;
		heading?: Snippet; // the scan's name and what it is, over the tabs
		children: Snippet;
		footer?: Snippet; // stays at the bottom of the panel, over what scrolls
	} = $props();

	let measured = $state(0);
	// The scrolling part's scrollbar, taken out of its right padding so its content keeps the
	// same margin on both sides.
	let bodyOuter = $state(0);
	let bodyInner = $state(0);
	let bar = $derived(Math.max(0, bodyOuter - bodyInner));
	let pull = $state<number | null>(null); // CSS px the sheet is dragged by
	let grabbed: { y: number; id: number } | null = null;
	const TAP = 8; // CSS px a tap moves less than,
	const FLICK = 40; // and a flick more

	// On a phone it's a sheet over the bottom of the map, folded down to the heading until it's
	// tapped or pulled up: it covers none of the map's width.
	$effect(() => {
		width = phone.on ? 0 : measured;
	});

	// Each scan opens on its map.
	onMount(() => phone.fold());

	// A tool takes taps on the map, so the sheet makes room for them.
	$effect(() => {
		if (tools.tool !== 'none') phone.fold();
	});

	function grab(e: PointerEvent) {
		if (e.button !== 0) return;
		(e.currentTarget as Element).setPointerCapture(e.pointerId);
		grabbed = { y: e.clientY, id: e.pointerId };
		pull = 0;
	}

	function drag(e: PointerEvent) {
		if (!grabbed || e.pointerId !== grabbed.id) return;
		const dy = e.clientY - grabbed.y;
		pull = phone.sheetOpen ? Math.max(0, dy) : Math.min(0, dy);
	}

	function letGo() {
		grabbed = null;
		pull = null;
	}

	// A tap toggles it; a flick either way opens or folds it.
	function release() {
		if (!grabbed) return;
		const dy = pull ?? 0;
		letGo();
		if (Math.abs(dy) < TAP) phone.sheetOpen = !phone.sheetOpen;
		else if (Math.abs(dy) > FLICK) phone.sheetOpen = dy < 0;
	}
</script>

<svelte:window
	onpointerdown={(e) => {
		if (phone.on && phone.sheetOpen && (e.target as Element).tagName === 'CANVAS') phone.fold();
	}}
/>

<aside
	class:hidden={hidden && !phone.on}
	class:with-footer={!!footer}
	class:sheet={phone.on}
	class:open={phone.sheetOpen}
	class:pulled={pull !== null}
	style:--pull={pull === null ? null : `${pull}px`}
	bind:clientWidth={measured}
>
	<header class:tabbed={tabs.length > 0}>
		{#if phone.on}
			<div
				class="grab"
				role="button"
				tabindex="0"
				aria-expanded={phone.sheetOpen}
				aria-label={phone.sheetOpen ? 'Fold the details down' : 'Show the details'}
				onpointerdown={grab}
				onpointermove={drag}
				onpointerup={release}
				onpointercancel={letGo}
				onkeydown={(e) => {
					if (e.key !== 'Enter' && e.key !== ' ') return;
					e.preventDefault();
					phone.sheetOpen = !phone.sheetOpen;
				}}
			>
				<span class="handle" aria-hidden="true"></span>
				{#if heading}<div class="heading">{@render heading()}</div>{/if}
			</div>
		{:else}
			<div class="top">
				<!-- The site's, not the scan's: set apart on a strip of its own. -->
				<a class="home" href="/" title="All the scans">
					<span class="chev" aria-hidden="true">‹</span>
					<img src="/favicon.svg" alt="" width="24" height="24" />
					Sightline Scans
				</a>
				<button
					class="icon"
					title={tip('panel', 'Hide this panel')}
					aria-label="Hide panel"
					onclick={() => (hidden = true)}
				>
					&#x2039;
				</button>
			</div>
			{#if heading}
				<div class="heading">{@render heading()}</div>
			{/if}
		{/if}
		{#if tabs.length}
			<nav class="tabs" aria-label="Mode">
				{#each tabs as t (t.id)}
					{#if t.href && tab !== t.id && !t.disabled}
						<a href={t.href} title={t.title}>{t.label}</a>
					{:else}
						<button
							class:on={tab === t.id}
							aria-current={tab === t.id ? 'page' : undefined}
							disabled={t.disabled}
							title={t.title}
							onclick={() => (tab = t.id)}
						>
							{t.label}
						</button>
					{/if}
				{/each}
			</nav>
		{/if}
	</header>
	<!-- Only this scrolls: the header and footer span the panel, its scrollbar beside none of them. -->
	<div
		class="body"
		bind:offsetWidth={bodyOuter}
		bind:clientWidth={bodyInner}
		style:padding-right="{Math.max(4, 16 - bar)}px"
	>
		{@render children()}
	</div>
	{#if footer}
		<footer>{@render footer()}</footer>
	{/if}
</aside>

{#if phone.on}
	<a class="back" href="/" aria-label="All the scans">
		<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M15 5l-7 7 7 7" /></svg>
	</a>
{:else if hidden}
	<button
		class="icon expand"
		title={tip('panel', 'Show the panel')}
		aria-label="Show panel"
		onclick={() => (hidden = false)}
	>
		&#x203A;
	</button>
{/if}

<style lang="scss">
	@use 'variables' as *;
	@use 'mixins' as *;

	// A column: the header on top, what scrolls, and the footer at the bottom however short the
	// rest is.
	aside {
		position: fixed;
		top: 0;
		left: 0;
		bottom: 0;
		width: $panel-width;
		display: flex;
		flex-direction: column;
		overflow: hidden;
		background: $panel;
		border-right: 1px solid $line;
		z-index: 10;

		&.hidden {
			display: none;
		}
	}

	header {
		flex: none;
		background: $panel-solid;
		padding: 0 16px;
	}

	.body {
		flex: 1 1 auto;
		min-height: 0;
		overflow-y: auto;
		scrollbar-gutter: stable;
		scrollbar-width: thin;
		padding: 0 16px 16px;
	}

	.body :global(section) {
		padding: 12px 0;
		border-top: 1px solid $line;
	}

	// Under the tabs' line, the first section needs no line of its own.
	header.tabbed + .body > :global(section:first-child) {
		border-top: 0;
	}

	.heading {
		padding: 0 0 12px;

		:global(h1) {
			overflow: hidden;
			text-overflow: ellipsis;
			white-space: nowrap;
		}

		:global(.hint) {
			margin: 4px 0 0;
		}
	}

	footer {
		flex: none;
		padding: 12px 16px;
		background: $panel-solid;
		border-top: 1px solid $line;
	}

	.top {
		display: flex;
		align-items: center;
		justify-content: space-between;
		margin: 0 -16px 14px;
		padding: 8px 12px 8px 10px;
		background: $bg;
		border-bottom: 1px solid $line;
	}

	.home {
		display: flex;
		align-items: center;
		gap: 8px;
		color: $text;
		text-decoration: none;
		font-size: 15px;
		font-weight: 600;
		padding: 4px 6px 4px 2px;
		border-radius: $radius;

		.chev {
			color: $muted;
			font-size: 22px;
			line-height: 1;
			padding: 0 2px 2px;
		}

		&:hover .chev {
			color: $accent-l;
		}

		&:focus-visible {
			@include focus-ring(1px);
		}
	}

	.tabs {
		display: grid;
		grid-auto-flow: column;
		grid-auto-columns: 1fr;
		margin: 0 -16px 4px;
		border-bottom: 1px solid $line;

		a,
		button {
			display: block;
			text-align: center;
			font: inherit;
			font-weight: 600;
			color: $muted;
			text-decoration: none;
			background: none;
			border: 0;
			border-bottom: 2px solid transparent;
			border-radius: 0;
			margin-bottom: -1px;
			padding: 9px 0 8px;
			cursor: pointer;

			&:hover:not(:disabled) {
				color: $text;
				background: none;
			}

			&:disabled {
				opacity: 0.45;
				cursor: default;
			}

			&:focus-visible {
				@include focus-ring(-2px);
			}
		}

		.on {
			color: $text;
			border-bottom-color: $accent;
		}
	}

	// The sheet: folded, only its heading shows (--peek, app.scss) and the rest is below the
	// screen; open, it's as tall as what's in it, up to most of the screen.
	aside.sheet {
		top: auto;
		right: 0;
		width: auto;
		max-height: calc(100dvh - 72px);
		border-right: 0;
		border-top: 1px solid $line;
		border-radius: 16px 16px 0 0;
		background: $panel-solid;
		box-shadow: 0 -6px 24px rgba(0, 0, 0, 0.45);
		padding-bottom: env(safe-area-inset-bottom);
		transform: translateY(calc(100% - var(--peek) + var(--pull, 0px)));
		transition: transform 0.25s cubic-bezier(0.2, 0.8, 0.2, 1);

		.body {
			overflow-y: hidden;
			scrollbar-gutter: auto;
			overscroll-behavior: contain;
		}

		&.open {
			transform: translateY(var(--pull, 0px));

			.body {
				overflow-y: auto;
			}
		}

		&.pulled {
			transition: none;
		}

		&.with-footer {
			padding-bottom: 0;
		}

		header {
			border-radius: 16px 16px 0 0;
		}

		.tabs {
			margin-bottom: 0;
		}

		footer {
			padding-bottom: calc(12px + env(safe-area-inset-bottom));
		}

		// A phone on its side: a card on the left, leaving the rest of the map in sight.
		@media (min-width: 600px) {
			right: auto;
			left: 12px;
			width: 400px;
			border: 1px solid $line;
			border-bottom: 0;
		}
	}

	.grab {
		display: flex;
		flex-direction: column;
		height: var(--peek-head);
		cursor: grab;
		touch-action: none;
		user-select: none;

		&:focus-visible {
			@include focus-ring(-2px);
		}

		.heading {
			padding: 0;
		}
	}

	.handle {
		display: block;
		width: 36px;
		height: 5px;
		margin: 8px auto 10px;
		border-radius: 3px;
		background: $button-line;
	}

	.back {
		position: fixed;
		top: calc(12px + env(safe-area-inset-top));
		left: 12px;
		z-index: 10;
		display: grid;
		place-items: center;
		width: 44px;
		height: 44px;
		border-radius: 50%;
		background: $panel;
		border: 1px solid $line;
		color: $text;
		box-shadow: 0 2px 8px rgba(0, 0, 0, 0.4);

		svg {
			width: 22px;
			height: 22px;
			fill: none;
			stroke: currentColor;
			stroke-width: 2.2;
			stroke-linecap: round;
			stroke-linejoin: round;
		}

		&:focus-visible {
			@include focus-ring;
		}
	}

	.icon {
		padding: 2px 10px;
		font-size: 18px;
		line-height: 1.2;
	}

	.expand {
		position: fixed;
		top: 12px;
		left: 12px;
		z-index: 10;
		background: $panel;
	}
</style>
