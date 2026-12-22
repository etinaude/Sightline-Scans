<script lang="ts">
	// Measuring and the vertical cross-section. Height cuts are the side bar's (RangeBar).
	import { tip } from '#lib/keys.ts';
	import { letter, tools, type MeasureT } from '#lib/tools.svelte.ts';
	import { view } from '#lib/view.svelte.ts';
	import { formatLength } from '#lib/viewer/coords.ts';

	const THICKNESS = { min: 0.05, max: 2 }; // metres

	let section = $derived(view.cuts.section);

	function describe(m: MeasureT) {
		const l = tools.lengths(m);
		if (!l) return { text: 'one point so far', parts: '' };
		const s = l.parts[0];
		const parts =
			m.points.length === 2 && s.level !== null && s.vertical !== null
				? `${formatLength(s.level)} level, ${formatLength(Math.abs(s.vertical))} ${s.vertical >= 0 ? 'up' : 'down'}`
				: m.points.length > 2
					? `${m.points.length} points`
					: '';
		return { text: formatLength(l.total), parts };
	}
</script>

<section>
	<div class="buttons">
		<button
			aria-pressed={tools.tool === 'measure'}
			class:on={tools.tool === 'measure'}
			title={tip('measure')}
			onclick={() => tools.use('measure')}
		>
			{tools.tool === 'measure' ? 'Measuring (Esc stops)' : 'Measure'}
		</button>
		<button
			aria-pressed={tools.tool === 'section'}
			class:on={tools.tool === 'section'}
			title={tip('section')}
			onclick={() => tools.use('section')}
		>
			{tools.tool === 'section'
				? 'Click the passage (Esc stops)'
				: section
					? 'Place the section again'
					: 'Cross-section'}
		</button>
	</div>
	{#if section}
		<div class="section">
			<div class="buttons">
				<button onclick={() => view.moveSection(-1)} title={tip('step', 'Move back')}>◀</button>
				<button onclick={() => view.moveSection(1)} title={tip('step', 'Move on')}>▶</button>
				<button onclick={() => view.turnSection(15)} title="Turn 15° anticlockwise">↺</button>
				<button onclick={() => view.turnSection(-15)} title="Turn 15° clockwise">↻</button>
				<button onclick={() => view.faceSection()} title="Look at it face on">Face on</button>
			</div>
			<label class="row">
				Thickness
				<span>
					<input
						type="number"
						min={THICKNESS.min}
						max={THICKNESS.max}
						step="0.05"
						value={section.thickness}
						onchange={(e) => {
							const v = parseFloat(e.currentTarget.value);
							if (v >= THICKNESS.min && v <= THICKNESS.max) view.setSectionThickness(v);
							else e.currentTarget.value = String(section.thickness);
						}}
					/>
					m
				</span>
			</label>
			<div class="buttons">
				<button onclick={() => view.setCuts({ ...view.cuts, section: null })}>
					Remove the section
				</button>
			</div>
		</div>
	{/if}
	{#if tools.measures.length > 1}
		<div class="buttons">
			<button onclick={() => tools.clearMeasures()}>Clear the measurements</button>
		</div>
	{/if}
	{#if tools.measures.length}
		<ol>
			{#each tools.measures as m, i (m.id)}
				{@const d = describe(m)}
				<li>
					<span class="name">{letter(i)}</span>
					<span class="len">{d.text}</span>
					<span class="parts">{d.parts}</span>
					<button
						class="small"
						title="Copy"
						aria-label="Copy {letter(i)}"
						onclick={() => tools.copy(d.text)}
					>
						⧉
					</button>
					<button
						class="small"
						title="Delete"
						aria-label="Delete {letter(i)}"
						onclick={() => tools.removeMeasure(m.id)}
					>
						×
					</button>
				</li>
			{/each}
		</ol>
	{/if}
</section>

<style lang="scss">
	@use 'variables' as *;

	.section {
		margin-top: 8px;
		padding: 8px 10px;
		border: 1px solid $line;
		border-radius: $radius;

		.buttons {
			margin-top: 0;
		}

		.row {
			margin: 8px 0;
		}
	}

	ol {
		list-style: none;
		padding: 0;
		margin: 8px 0 0;
	}

	li {
		display: grid;
		grid-template-columns: 22px auto 1fr auto auto;
		align-items: center;
		gap: 6px;
		padding: 3px 0;
		border-bottom: 1px solid $line;
	}

	.name {
		color: $muted;
		font-weight: 600;
	}

	.len {
		font-variant-numeric: tabular-nums;
	}

	.parts {
		color: $muted;
		font-size: 12px;
	}
</style>
