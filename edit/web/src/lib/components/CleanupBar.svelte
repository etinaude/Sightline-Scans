<script lang="ts" module>
	import type { TaskT } from '#lib/types/types.ts';

	// A clean-up's own steps, finding what to mark and deleting it, show their progress in its bar.
	// Others (walls, a save) can run while something is marked: theirs is Finish's.
	const DELETES: (TaskT | null | undefined)[] = ['drop', 'area', 'cut'];
	export const cleaning = (task: TaskT | null | undefined) =>
		task === 'find' || DELETES.includes(task);
</script>

<script lang="ts">
	// What's about to be deleted (cleanup.svelte.ts), over the timeline: how much, how far to take
	// it, and Delete.
	import { AMOUNTS, cleanup } from '#lib/cleanup.svelte.ts';
	import { tip } from '#lib/keys.ts';
	import { session } from '#lib/session.svelte.ts';
	import { tools } from '#lib/tools.svelte.ts';

	let { inset }: { inset: number } = $props();

	let working = $derived(cleanup.busy); // any step: nothing can change meanwhile
	let task = $derived(session.busy ? session.job.task : null);
	let deleting = $derived(DELETES.includes(task));
	let amounts = $derived(
		cleanup.kind === 'strays' || cleanup.kind === 'ghosts' ? AMOUNTS[cleanup.kind] : null
	);
	// An area with nothing drawn, and its tool put away, has nothing to say.
	let shown = $derived(
		cleanup.kind !== null && (cleanup.kind !== 'area' || tools.tool === 'area' || cleanup.count > 0)
	);
</script>

{#if shown}
	<div class="bar" role="toolbar" aria-label="Clean up" style:margin-left="{inset / 2}px">
		<span class="count" class:none={!cleanup.count} role="status">
			{#if cleanup.looking}
				Looking…
			{:else}
				{cleanup.total.toLocaleString()} points
			{/if}
		</span>

		{#if amounts && !cleanup.looking}
			<label class="amount" title="Take less or more">
				<i class="less"></i>
				<input
					type="range"
					min="0"
					max={amounts.max}
					step={amounts.step}
					value={cleanup.amount}
					disabled={working}
					aria-label="How much to take"
					oninput={(e) => cleanup.setAmount(e.currentTarget.valueAsNumber)}
				/>
				<i class="more"></i>
			</label>
		{:else if cleanup.kind === 'area'}
			<div class="draw" role="group" aria-label="Draw to">
				<button
					class:on={!cleanup.taking}
					aria-pressed={!cleanup.taking}
					aria-label="Add to the area"
					title="Draw to add"
					disabled={working}
					onclick={() => (cleanup.taking = false)}
				>
					<svg viewBox="0 0 16 16"><path d="M8 3v10M3 8h10" /></svg>
				</button>
				<button
					class:on={cleanup.taking}
					aria-pressed={cleanup.taking}
					aria-label="Take away from the area"
					title="Draw to take away (Alt)"
					disabled={working}
					onclick={() => (cleanup.taking = true)}
				>
					<svg viewBox="0 0 16 16"><path d="M3 8h10" /></svg>
				</button>
				<button
					aria-label="Everything else instead"
					title="Everything else instead"
					disabled={working || !cleanup.count}
					onclick={() => cleanup.invert()}
				>
					<svg viewBox="0 0 16 16">
						<circle cx="8" cy="8" r="5.5" /><path class="solid" d="M8 2.5a5.5 5.5 0 0 1 0 11z" />
					</svg>
				</button>
			</div>
		{/if}

		{#if !cleanup.looking}
			<button
				class="delete"
				disabled={working || !cleanup.count}
				title={tip('delete')}
				onclick={() => cleanup.delete()}
			>
				{deleting ? 'Deleting…' : 'Delete'}
			</button>
		{/if}
		<button
			class="close"
			aria-label="Cancel"
			title={tip('escape', 'Cancel')}
			onclick={() => (deleting ? session.cancel(true) : cleanup.clear())}
		>
			<svg viewBox="0 0 16 16"><path d="M4 4l8 8M12 4l-8 8" /></svg>
		</button>
		{#if cleaning(task)}<div class="progress" style:width="{session.finishBar * 100}%"></div>{/if}
	</div>
{/if}

<style lang="scss">
	@use 'variables' as *;

	// Where a tool's hint goes (Viewport).
	.bar {
		position: fixed;
		bottom: 70px;
		left: 50%;
		transform: translateX(-50%);
		z-index: 10;
		display: flex;
		align-items: center;
		gap: 12px;
		padding: 6px 6px 6px 14px;
		background: $panel-solid;
		border: 1px solid $line;
		border-radius: 10px;
		box-shadow: 0 4px 18px rgba(0, 0, 0, 0.5);
		overflow: hidden;
		white-space: nowrap;
	}

	.count {
		min-width: 112px;
		font-variant-numeric: tabular-nums;

		&::before {
			content: '';
			display: inline-block;
			width: 9px;
			height: 9px;
			margin-right: 8px;
			border-radius: 50%;
			background: $removed;
		}

		&.none {
			color: $muted;

			&::before {
				background: $button-line;
			}
		}
	}

	svg {
		display: block;
		width: 16px;
		height: 16px;
		fill: none;
		stroke: currentColor;
		stroke-width: 1.6;
		stroke-linecap: round;

		.solid {
			fill: currentColor;
			stroke: none;
		}
	}

	.amount {
		display: flex;
		align-items: center;
		gap: 8px;

		input {
			width: 120px;
			margin: 0;
			accent-color: $removed;
		}

		i {
			border-radius: 50%;
			background: $muted;
		}

		.less {
			width: 4px;
			height: 4px;
		}

		.more {
			width: 10px;
			height: 10px;
		}
	}

	.draw {
		display: flex;
		gap: 2px;

		button {
			padding: 6px;
			background: none;
			border-color: transparent;
			color: $muted;

			&:hover:not(:disabled) {
				color: $text;
				background: $button;
			}

			&.on {
				color: $text;
				background: $button-l;
			}
		}
	}

	.delete {
		background: $removed;
		border-color: $removed;
		color: #fff;
		font-weight: 600;

		&:hover:not(:disabled) {
			background: $error;
			border-color: $error;
		}
	}

	.close {
		padding: 6px;
		margin-left: -6px;
		background: none;
		border-color: transparent;
		color: $muted;

		&:hover {
			color: $text;
		}
	}

	.progress {
		position: absolute;
		left: 0;
		bottom: 0;
		height: 2px;
		background: $removed;
		transition: width 0.3s;
	}
</style>
