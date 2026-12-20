<script lang="ts">
	// The Scans page's search: / goes to it from anywhere on the page, and Escape clears it.

	let { value = $bindable() }: { value: string } = $props();

	let input: HTMLInputElement;

	const typing = (el: EventTarget | null) =>
		el instanceof HTMLElement && el.matches('input:not([type=checkbox]), textarea, select');

	function clear() {
		value = '';
		input.focus();
	}
</script>

<svelte:window
	onkeydown={(e) => {
		if (e.key !== '/' || e.ctrlKey || e.metaKey || e.altKey || typing(e.target)) return;
		e.preventDefault();
		input.focus();
		input.select();
	}}
/>

<div class="search" role="search">
	<svg viewBox="0 0 24 24" aria-hidden="true">
		<circle cx="10.5" cy="10.5" r="6.5" />
		<path d="m15.5 15.5 5 5" />
	</svg>
	<input
		bind:this={input}
		bind:value
		type="search"
		placeholder="Search scans, places and tags"
		aria-label="Search the scans"
		aria-keyshortcuts="/"
		autocomplete="off"
		enterkeyhint="search"
		onkeydown={(e) => {
			if (e.key === 'Escape' && value) {
				e.preventDefault();
				clear();
			} else if (e.key === 'Enter') input.blur(); // folds a phone's keyboard away
		}}
	/>
	{#if value}
		<button type="button" class="small" aria-label="Clear the search" title="Clear" onclick={clear}>
			×
		</button>
	{:else}
		<kbd aria-hidden="true">/</kbd>
	{/if}
</div>

<style lang="scss">
	@use 'variables' as *;
	@use 'mixins' as *;

	.search {
		position: relative;
		display: flex;
		align-items: center;

		> svg {
			position: absolute;
			left: 16px;
			width: 20px;
			height: 20px;
			fill: none;
			stroke: $muted;
			stroke-width: 2;
			stroke-linecap: round;
			pointer-events: none;
		}

		&:focus-within > svg {
			stroke: $accent;
		}
	}

	// 16 px, or a phone zooms in on the field.
	input[type='search'] {
		width: 100%;
		height: 48px;
		font-size: 16px;
		padding: 0 48px;
		border-radius: 24px;
		background: $item;
		text-overflow: ellipsis;
		appearance: none;

		&:hover {
			border-color: $muted;
		}

		&::placeholder {
			color: $muted;
			opacity: 1;
		}

		&::-webkit-search-cancel-button {
			display: none;
		}
	}

	button.small {
		position: absolute;
		right: 7px;
		width: 34px;
		height: 34px;
		font-size: 20px;
		border-radius: 50%;
	}

	kbd {
		position: absolute;
		right: 16px;
		padding: 2px 7px;
		border: 1px solid $button-line;
		border-radius: 5px;
		font: 12px $mono;
		color: $muted;
		pointer-events: none;

		@include phone {
			display: none;
		}
	}
</style>
