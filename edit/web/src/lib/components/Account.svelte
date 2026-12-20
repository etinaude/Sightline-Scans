<script lang="ts">
	// The avatar in the top right corner of every page: it signs in, or, signed in, opens a menu to
	// sign out. Only the owner stays signed in.
	import { onMount } from 'svelte';
	import { account } from '#lib/account.svelte.ts';
	import { configured } from '#lib/firebase.ts';

	let open = $state(false);
	let root = $state<HTMLDivElement>();
	let avatar = $state<HTMLButtonElement>();

	onMount(() => account.start());

	let who = $derived(account.user?.name || account.user?.email || '');

	// Before the map's keys (Viewport, also on the window), so Escape only closes the menu.
	function keydown(e: KeyboardEvent) {
		if (open && e.key === 'Escape') {
			e.stopPropagation();
			open = false;
			avatar?.focus();
		}
	}
</script>

<svelte:window
	onpointerdown={(e) => {
		if (open && !root?.contains(e.target as Node)) open = false;
	}}
	onkeydowncapture={keydown}
/>

{#if configured}
	<div class="account" bind:this={root}>
		{#if account.user}
			<span class="editing" title="Signed in: you can change scans">Editing</span>
			<button
				bind:this={avatar}
				class="avatar on"
				aria-haspopup="menu"
				aria-expanded={open}
				aria-label="Signed in as {who}"
				title="Signed in as {who}"
				onclick={() => (open = !open)}
			>
				{#if account.user.photo}
					<img src={account.user.photo} alt="" referrerpolicy="no-referrer" />
				{:else}
					<span class="initial" aria-hidden="true">{who.slice(0, 1).toUpperCase()}</span>
				{/if}
			</button>
			{#if open}
				<div class="menu" role="menu">
					<div class="who">
						<strong>{account.user.name ?? 'Signed in'}</strong>
						{#if account.user.email}<span>{account.user.email}</span>{/if}
					</div>
					<button
						role="menuitem"
						onclick={() => {
							open = false;
							account.signOut();
						}}
					>
						Sign out
					</button>
				</div>
			{/if}
		{:else}
			<button
				bind:this={avatar}
				class="avatar"
				class:busy={account.busy || !account.ready}
				aria-label="Sign in to edit"
				title="Sign in to edit"
				disabled={account.busy}
				onclick={() => account.signIn()}
			>
				<svg viewBox="0 0 24 24" aria-hidden="true">
					<circle cx="12" cy="9" r="4" />
					<path d="M4 20.5c1.2-3.9 4.3-6 8-6s6.8 2.1 8 6" />
				</svg>
			</button>
		{/if}
		{#if account.error}
			<p class="error" role="alert">
				{account.error}
				<button class="small" aria-label="Dismiss" onclick={() => (account.error = null)}>×</button>
			</p>
		{/if}
	</div>
{/if}

<style lang="scss">
	@use 'variables' as *;
	@use 'mixins' as *;

	.account {
		position: fixed;
		top: var(--account-top, 12px); // a page with a taller header sets it
		right: 20px;
		z-index: 25;
		display: flex;
		align-items: center;
		gap: 10px;
	}

	.avatar {
		width: 36px;
		height: 36px;
		padding: 0;
		border-radius: 50%;
		display: grid;
		place-items: center;
		overflow: hidden;
		background: $button;
		border: 1px solid $button-line;
		color: $muted;

		svg {
			width: 22px;
			height: 22px;
			fill: none;
			stroke: currentColor;
			stroke-width: 1.7;
			stroke-linecap: round;
		}

		&:hover:not(:disabled) {
			color: $text;
		}

		&.busy {
			border-color: $accent;
			border-top-color: transparent;
			animation: spin 0.9s linear infinite;

			svg {
				animation: spin 0.9s linear infinite reverse;
			}
		}

		&.on {
			border: 0;
			box-shadow:
				0 0 0 2px $bg,
				0 0 0 4px $accent;
		}

		img,
		.initial {
			width: 100%;
			height: 100%;
			border-radius: 50%;
		}

		.initial {
			display: grid;
			place-items: center;
			background: $accent-t;
			color: $accent;
			font-weight: 600;
			font-size: 15px;
		}
	}

	.editing {
		font-size: 12.5px;
		font-weight: 600;
		color: $accent-text;
		background: $accent;
		border-radius: 999px;
		padding: 3px 10px;
		box-shadow: 0 1px 6px rgba(0, 0, 0, 0.35);
	}

	.menu {
		position: absolute;
		top: calc(100% + 10px);
		right: 0;
		min-width: 220px;
		@include popup-menu;

		.who {
			display: grid;
			gap: 2px;
			padding: 8px 10px 10px;
			border-bottom: 1px solid $line;
			margin-bottom: 4px;

			span {
				color: $muted;
				font-size: 12.5px;
				overflow: hidden;
				text-overflow: ellipsis;
			}
		}

		button {
			@include menu-item;
			padding: 7px 10px;

			&:hover,
			&:focus-visible {
				background: $button-l;
				outline: none;
			}
		}
	}

	.error {
		position: absolute;
		top: calc(100% + 10px);
		right: 0;
		width: 280px;
		margin: 0;
		padding: 8px 10px;
		background: $panel-solid;
		border: 1px solid $error;
		border-radius: $radius;
		color: $error;
		font-size: 12.5px;
		display: flex;
		gap: 6px;
		align-items: flex-start;
	}

	@keyframes spin {
		to {
			transform: rotate(360deg);
		}
	}
</style>
