<script lang="ts" generics="T extends string">
	// A row of buttons, one of them on: a choice between a few options.
	type OptionT = { value: T; label: string; disabled?: boolean; title?: string };

	let {
		options,
		value,
		label,
		onselect
	}: { options: OptionT[]; value: T; label: string; onselect: (value: T) => void } = $props();
</script>

<div class="seg" role="group" aria-label={label}>
	{#each options as o (o.value)}
		<button
			class:on={o.value === value}
			aria-pressed={o.value === value}
			disabled={o.disabled}
			title={o.title}
			onclick={() => onselect(o.value)}
		>
			{o.label}
		</button>
	{/each}
</div>

<style lang="scss">
	@use 'variables' as *;

	.seg {
		display: flex;

		button {
			border-radius: 0;
			flex: 1;

			&:first-child {
				border-radius: $radius 0 0 $radius;
			}

			&:last-child {
				border-radius: 0 $radius $radius 0;
			}

			& + button {
				border-left: 0;
			}

			&.on {
				background: $accent;
				border-color: $accent;
				color: $accent-text;
			}
		}
	}
</style>
