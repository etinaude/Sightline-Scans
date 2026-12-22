<script lang="ts">
	// A scan's Info, read-only. Its place is the panel's title (the scan's name), so isn't repeated
	// here.
	import EntranceMap from '#lib/components/EntranceMap.svelte';
	import Tag from '#lib/components/Tag.svelte';
	import { fmtSize } from '#lib/format.ts';
	import { aboutText, fmtCoords, osmLink, type CloudInfoT } from '#lib/info.ts';
	import { knownTags } from '#lib/tags.ts';

	let {
		info,
		photo = null,
		approx = false,
		notes = null,
		files = [],
		noEntrance
	}: {
		info: Pick<CloudInfoT, 'description' | 'tags' | 'entrance'> | null | undefined;
		photo?: string | null; // its link
		approx?: boolean; // the entrance is only roughly there (to about a kilometre)
		notes?: string | null; // shown with the description (info.ts aboutText)
		files?: { name: string; size: number; href: string }[];
		noEntrance: string; // what to say when there's no entrance to show
	} = $props();

	let about = $derived(aboutText(info?.description, notes));
	let tags = $derived(knownTags(info?.tags));
	let entrance = $derived(info?.entrance ?? null);
	let copied = $state(''); // how copying the coordinates went, for a moment

	async function copy() {
		if (!entrance) return;
		try {
			await navigator.clipboard.writeText(fmtCoords(entrance));
			copied = 'Copied';
		} catch {
			copied = "Couldn't copy"; // no clipboard (an insecure page), or refused
		}
		setTimeout(() => (copied = ''), 1500);
	}
</script>

{#if about}
	<section>
		<h2>Description</h2>
		<p class="text">{about}</p>
	</section>
{/if}

{#if tags.length}
	<section>
		<ul class="tags" aria-label="Tags">
			{#each tags as t (t.id)}<li><Tag id={t.id} /></li>{/each}
		</ul>
	</section>
{/if}

<section>
	<h2>Location</h2>
	{#if entrance}
		<EntranceMap pin={approx ? null : entrance} area={approx ? entrance : null} />
		<p class="where">
			{#if approx}
				Within about 1 km of {fmtCoords(entrance, 2)}
			{:else}
				<button class="coords" title="Copy the coordinates" onclick={copy}>
					{fmtCoords(entrance)}
				</button>
				{#if entrance.alt !== null}<span class="alt">{Math.round(entrance.alt)} m</span>{/if}
				{#if copied}<span class:ok={copied === 'Copied'}>{copied}</span>{/if}
			{/if}
			<a href={osmLink(entrance, approx ? 13 : 16)} target="_blank" rel="noopener">
				OpenStreetMap ↗
			</a>
		</p>
	{:else}
		<p class="hint">{noEntrance}</p>
	{/if}
	{#if photo}
		<a class="photo" href={photo} target="_blank" rel="noopener" title="The photo at full size">
			<img src={photo} alt="The place" />
		</a>
	{/if}
</section>

{#if files.length}
	<section>
		<h2>Files</h2>
		<ul class="files">
			{#each files as f (f.name)}
				<li>
					<a href={f.href} download={f.name} title="Download {f.name}">{f.name}</a>
					<span>{fmtSize(f.size)}</span>
				</li>
			{/each}
		</ul>
	</section>
{/if}

<style lang="scss">
	@use 'variables' as *;
	@use 'mixins' as *;

	ul.files {
		@include file-list(0);
	}

	.photo {
		display: block;
		margin-top: 10px;
		border-radius: $radius;
		overflow: hidden;
		border: 1px solid $line;

		&:focus-visible {
			@include focus-ring;
		}

		img {
			display: block;
			width: 100%;
			max-height: 260px;
			object-fit: cover;
		}
	}

	.tags {
		list-style: none;
		margin: 0;
		padding: 0;
		display: flex;
		flex-wrap: wrap;
		gap: 6px;
	}

	.text {
		margin: 0;
		white-space: pre-wrap;
		line-height: 1.5;
		overflow-wrap: anywhere;
	}

	.where {
		display: flex;
		flex-wrap: wrap;
		align-items: baseline;
		gap: 4px 10px;
		margin: 8px 0 0;
		font-size: 13px;

		a {
			margin-left: auto;
		}
	}

	.coords {
		font: 12.5px $mono;
		padding: 0;
		border: 0;
		background: none;
		color: $text;
		cursor: copy;

		&:hover:not(:disabled) {
			background: none;
			color: $accent-l;
		}
	}

	.alt {
		color: $muted;
	}

	.ok {
		color: $ok;
		font-size: 12.5px;
	}
</style>
