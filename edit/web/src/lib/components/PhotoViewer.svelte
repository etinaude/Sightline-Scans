<script lang="ts">
	// A marker's photos, large, over everything (tools.showing). Its keys are Viewport's.
	import { phone } from '#lib/phone.svelte.ts';
	import { tools } from '#lib/tools.svelte.ts';
	import { view } from '#lib/view.svelte.ts';

	let marker = $derived(tools.markers.find((m) => m.id === tools.showing?.id) ?? null);
	let i = $derived(tools.showing?.i ?? 0);
	let name = $derived(marker?.photos[i] ?? null);
	let count = $derived(marker?.photos.length ?? 0);

	let dialog = $state<HTMLDialogElement | null>(null);
	let shut = $state<HTMLButtonElement | null>(null);

	// Opened, focus goes to Close (from the pin or thumbnail that opened it), and back on closing:
	// the dialog is taken off the page rather than closed, which leaves that to do here.
	$effect(() => {
		if (!dialog) return;
		const opener = document.activeElement instanceof HTMLElement ? document.activeElement : null;
		dialog.showModal();
		shut?.focus();
		return () => {
			if (opener?.isConnected) opener.focus();
		};
	});

	const close = () => (tools.showing = null);

	// A swipe across the photo goes to the next or the one before, as in a phone's gallery.
	const SWIPE = 50; // CSS px it goes at least
	let swipeFrom: number | null = null;
	function swiped(e: PointerEvent) {
		if (swipeFrom === null || count < 2) return;
		const dx = e.clientX - swipeFrom;
		swipeFrom = null;
		if (Math.abs(dx) > SWIPE) tools.stepPhoto(dx < 0 ? 1 : -1);
	}

	function goThere() {
		if (marker) view.lookAt(marker.p);
		phone.fold();
		close();
	}
</script>

{#if marker && name}
	<!-- A click beside the photo and its bar is on the dialog itself, or its backdrop. -->
	<dialog
		aria-label="Photos at {marker.name}"
		bind:this={dialog}
		onclick={(e) => {
			if (e.target === dialog) close();
		}}
		onclose={close}
	>
		<div
			class="frame"
			role="presentation"
			onpointerdown={(e) => (swipeFrom = e.clientX)}
			onpointerup={swiped}
			onpointercancel={() => (swipeFrom = null)}
		>
			<img
				src={tools.photoUrl(name)}
				alt={count > 1 ? `Photo ${i + 1} of ${count} at ${marker.name}` : `At ${marker.name}`}
			/>
			{#if count > 1}
				<button
					class="nav prev"
					aria-label="Previous photo"
					title="Previous (←)"
					onclick={() => tools.stepPhoto(-1)}
				>
					‹
				</button>
				<button
					class="nav next"
					aria-label="Next photo"
					title="Next (→)"
					onclick={() => tools.stepPhoto(1)}
				>
					›
				</button>
			{/if}
		</div>
		<div class="bar">
			<div class="caption">
				<strong>{marker.name}</strong>
				{#if count > 1}<span class="muted">{i + 1} of {count}</span>{/if}
				{#if marker.note}<p>{marker.note}</p>{/if}
			</div>
			<div class="actions">
				<button onclick={goThere}>Go there</button>
				{#if tools.canMark}
					<button onclick={() => tools.removePhoto(marker.id, name)}>Take it off</button>
				{/if}
				<button
					class="shut"
					aria-label="Close"
					title="Close (Esc)"
					bind:this={shut}
					onclick={close}
				>
					×
				</button>
			</div>
		</div>
	</dialog>
{/if}

<style lang="scss">
	@use 'variables' as *;
	@use 'mixins' as *;

	dialog {
		position: fixed;
		inset: 20px;
		width: auto;
		height: auto;
		max-width: none;
		max-height: none;
		margin: 0;
		padding: 0;
		border: 0;
		background: none;
		color: inherit;
		overflow: visible;
		display: flex;
		flex-direction: column;
		align-items: center;
		justify-content: center;
		gap: 10px;

		&::backdrop {
			background: rgba(5, 7, 9, 0.88);
		}

		@include phone {
			inset: env(safe-area-inset-top) 0 calc(12px + env(safe-area-inset-bottom));
		}
	}

	.frame {
		position: relative;

		img {
			display: block;
			max-width: calc(100vw - 40px);
			max-height: calc(100vh - 130px);
			object-fit: contain;
			border-radius: $radius;
			background: $item;

			// Edge to edge, as phones show photos.
			@include phone {
				max-width: 100vw;
				max-height: calc(100dvh - 150px);
				border-radius: 0;
				touch-action: pan-y;
			}
		}
	}

	.nav {
		position: absolute;
		top: 50%;
		transform: translateY(-50%);
		width: 44px;
		height: 64px;
		padding: 0;
		font-size: 34px;
		line-height: 1;
		background: rgba($bg, 0.6);
		border-color: transparent;

		// Swiping steps through them on a phone.
		@include phone {
			display: none;
		}

		&.prev {
			left: 8px;
		}

		&.next {
			right: 8px;
		}
	}

	.bar {
		display: flex;
		align-items: center;
		gap: 16px;
		max-width: min(900px, 100%);
		padding: 8px 10px 8px 14px;
		background: $panel;
		border: 1px solid $line;
		border-radius: $radius;

		// Pinned to the bottom, so it doesn't jump with each photo's shape.
		@include phone {
			position: fixed;
			left: 12px;
			right: 12px;
			bottom: calc(12px + env(safe-area-inset-bottom));
			max-width: none;
			justify-content: space-between;
		}
	}

	.caption {
		min-width: 0;

		.muted {
			color: $muted;
			margin-left: 8px;
			font-size: 13px;
		}

		p {
			margin: 4px 0 0;
			color: $muted;
			font-size: 13px;
			white-space: pre-wrap;
		}
	}

	.actions {
		display: flex;
		gap: 6px;
		flex-shrink: 0;
	}

	.shut {
		font-size: 18px;
		line-height: 1;
		padding: 5px 11px;

		// In the corner, where a phone's photo viewer has it.
		@include phone {
			position: fixed;
			top: calc(12px + env(safe-area-inset-top));
			right: 12px;
			width: 44px;
			height: 44px;
			padding: 0;
			border-radius: 50%;
			font-size: 22px;
			background: rgba($bg, 0.7);
		}
	}
</style>
