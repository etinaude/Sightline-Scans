<script lang="ts">
	// Named spots on the map (a squeeze, a sump, a survey station), each with the photos taken
	// there. Editable only on the Publish page, as they go online with what's shown there.
	import { tip } from '#lib/keys.ts';
	import { phone } from '#lib/phone.svelte.ts';
	import { CAMERA, tools, type MarkerT } from '#lib/tools.svelte.ts';
	import { view } from '#lib/view.svelte.ts';

	let editable = $derived(tools.canMark);
	let photos = $derived(tools.canAddPhotos);

	function go(m: MarkerT) {
		view.lookAt(m.p);
		phone.fold();
	}
</script>

<section>
	<h2>Markers</h2>
	{#if editable}
		<div class="buttons">
			<button
				aria-pressed={tools.tool === 'marker'}
				class:on={tools.tool === 'marker'}
				title={tip('marker')}
				onclick={() => tools.use('marker')}
			>
				{tools.tool === 'marker' ? 'Adding (Esc stops)' : 'Add a marker'}
			</button>
		</div>
		{#if photos && tools.markers.length}
			<p class="hint">The camera on a marker adds photos taken there.</p>
		{/if}
	{/if}
	{#if tools.markers.length}
		<ul>
			{#each tools.markers as m (m.id)}
				<li>
					<div class="row">
						<button
							class="small go"
							title="Go there"
							aria-label="Go to {m.name}"
							onclick={() => go(m)}
						>
							◎
						</button>
						{#if editable}
							<input
								type="text"
								value={m.name}
								aria-label="Marker name"
								maxlength="60"
								onchange={(e) => tools.renameMarker(m.id, e.currentTarget.value)}
							/>
							{#if photos}
								<label class="pick" title="Add photos taken here">
									<svg viewBox="0 0 24 24" width="16" height="16" aria-hidden="true">
										<path d={CAMERA} />
									</svg>
									<input
										type="file"
										accept="image/*"
										multiple
										aria-label="Add photos to {m.name}"
										onchange={(e) => {
											const files = [...(e.currentTarget.files ?? [])];
											e.currentTarget.value = '';
											tools.addPhotos(m.id, files);
										}}
									/>
								</label>
							{/if}
							<button
								class="small"
								title="Delete"
								aria-label="Delete {m.name}"
								onclick={() => tools.removeMarker(m.id)}
							>
								×
							</button>
						{:else}
							<button class="link" onclick={() => go(m)}>{m.name}</button>
						{/if}
					</div>
					{#if m.photos.length}
						<div class="photos">
							{#each m.photos as name, i (name)}
								<span class="photo">
									<button
										class="thumb"
										title="Show it"
										aria-label="Photo {i + 1} of {m.name}"
										onclick={() => tools.showPhotos(m.id, i)}
									>
										<img src={tools.photoUrl(name)} alt="" loading="lazy" />
									</button>
									{#if editable}
										<button
											class="off"
											title="Take this photo off"
											aria-label="Take photo {i + 1} off {m.name}"
											onclick={() => tools.removePhoto(m.id, name)}
										>
											×
										</button>
									{/if}
								</span>
							{/each}
						</div>
					{/if}
				</li>
			{/each}
		</ul>
	{/if}
	{#if tools.adding}
		<p class="hint" role="status">
			Adding {tools.adding === 1 ? 'a photo' : `${tools.adding} photos`}…
		</p>
	{/if}
	{#if tools.photoError}<p class="error" role="alert">{tools.photoError}</p>{/if}
	{#if tools.saveError}<p class="error" role="alert">{tools.saveError}</p>{/if}
</section>

<style lang="scss">
	@use 'variables' as *;
	@use 'mixins' as *;

	ul {
		list-style: none;
		padding: 0;
		margin: 8px 0 0;
	}

	li {
		margin-bottom: 6px;

		@include phone {
			margin-bottom: 0;
		}
	}

	.row {
		display: flex;
		align-items: center;
		gap: 4px;

		input[type='text'] {
			flex: 1;
			min-width: 0;
			padding: 3px 6px;
		}
	}

	.go {
		color: $warn;
	}

	.link {
		background: transparent;
		border: 0;
		padding: 2px 4px;
		text-align: left;

		// The whole row is the target.
		@include phone {
			flex: 1;
		}

		&:hover {
			text-decoration: underline;
			background: transparent;
		}
	}

	svg {
		display: block;
		fill: none;
		stroke: currentColor;
		stroke-width: 1.8;
		stroke-linejoin: round;
	}

	// The camera: looks like the row's other small buttons.
	.pick {
		padding: 3px 5px;
		color: $muted;
		border-radius: $radius;
		cursor: pointer;

		&:hover {
			color: $text;
		}
	}

	.photos {
		display: flex;
		flex-wrap: wrap;
		gap: 6px;
		margin: 6px 0 2px 26px;
	}

	.photo {
		position: relative;

		&:hover .off,
		.off:focus-visible {
			opacity: 1;
		}
	}

	.thumb {
		display: block;
		width: 56px;
		height: 56px;
		padding: 0;
		overflow: hidden;
		background: $item;

		img {
			display: block;
			width: 100%;
			height: 100%;
			object-fit: cover;
		}
	}

	// Taking a photo off: shown over its corner on hover or focus.
	.off {
		position: absolute;
		top: -6px;
		right: -6px;
		width: 20px;
		height: 20px;
		padding: 0;
		border-radius: 50%;
		font-size: 13px;
		line-height: 1;
		opacity: 0;
	}

	.error {
		color: $error;
		font-size: 12.5px;
		margin: 6px 0 0;
	}
</style>
