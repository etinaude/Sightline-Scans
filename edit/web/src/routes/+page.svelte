<script lang="ts">
	// The home page: the online library's scans (the hidden ones too for the owner) and, in the
	// editor, the scans on this computer; searched, filtered by tag and sorted together.
	import { onMount, tick } from 'svelte';
	import { replaceState } from '$app/navigation';
	import { page } from '$app/state';
	import { account } from '#lib/account.svelte.ts';
	import { tokenUrl } from '#lib/api.ts';
	import { browse } from '#lib/browse.svelte.ts';
	import { cardOf, cloud, cloudText, pointsText } from '#lib/cloud.svelte.ts';
	import Alert from '#lib/components/Alert.svelte';
	import Filters from '#lib/components/Filters.svelte';
	import Loader from '#lib/components/Loader.svelte';
	import ScanCard from '#lib/components/ScanCard.svelte';
	import SearchBox from '#lib/components/SearchBox.svelte';
	import SiteFooter from '#lib/components/SiteFooter.svelte';
	import SortMenu from '#lib/components/SortMenu.svelte';
	import Tag from '#lib/components/Tag.svelte';
	import TypeBar from '#lib/components/TypeBar.svelte';
	import { fmtSize } from '#lib/files.ts';
	import { configured, fbMessage, NOT_SET_UP } from '#lib/firebase.ts';
	import { SCAN_TYPES } from '#lib/info.ts';
	import { KINDS, KIND_LABEL, library, localText, when } from '#lib/library.svelte.ts';
	import { EDITOR, EMULATORS } from '#lib/mode.ts';
	import { phone } from '#lib/phone.svelte.ts';
	import { tagCounts } from '#lib/scanlist.ts';
	import type { CloudScanT, ScanT } from '#lib/types/types.ts';

	let main: HTMLElement;
	let changing = $state<string | null>(null); // a scan whose visibility is being changed
	let changeError = $state<string | null>(null);
	let scrolled = $state(false); // the list has gone under the header

	browse.read(page.url.searchParams);

	onMount(() => {
		account.start();
		const stop = EDITOR ? library.watch() : () => {};
		// Back from a scan: where the list was left.
		tick().then(() => (main.scrollTop = browse.scrollTop));
		return stop;
	});

	// Read the online list once sign-in is known, and again when the owner signs in or out.
	$effect(() => {
		if (!configured || !account.ready) return;
		if (!cloud.loaded || cloud.asOwner !== account.owner) cloud.refresh();
	});

	// The address says what's shown, so a link to it shows the same. Once the typing stops for a
	// moment: browsers refuse a page that changes its address too often.
	$effect(() => {
		const query = browse.query;
		const timer = setTimeout(() => {
			if (location.search !== query) replaceState(location.pathname + query + location.hash, {});
		}, 200);
		return () => clearTimeout(timer);
	});

	let online = $derived(cloud.shown(browse, browse.sort));
	let here = $derived(EDITOR ? library.shown(browse, browse.sort) : []);
	let all = $derived([
		...cloud.scans.map(cloudText),
		...(EDITOR ? library.ofKinds.map(localText) : [])
	]);
	let counts = $derived(tagCounts(all, browse));
	let present = $derived([...new Set(all.flatMap((s) => s.tags))]);
	let types = $derived(
		SCAN_TYPES.filter((t) => present.includes(t.id) || browse.tags.includes(t.id))
	);

	// From a card: its scan may now be far up the page.
	function filterBy(id: string) {
		if (!browse.tags.includes(id)) browse.toggle(id);
		main.scrollTop = 0;
	}

	// About how many cards show before scrolling (a few rows of a wide window's).
	const FIRST = 8;

	const extent = (min: number[], max: number[]) =>
		`${min.map((a, i) => (max[i] - a).toFixed(0)).join(' × ')} m`;
	const localExtent = (e: [number, number, number]) =>
		`${e.map((v) => v.toFixed(0)).join(' × ')} m`;

	// In the editor a published scan opens as the scan on this computer it came from, when that's
	// here: there it can be edited, and published again.
	function opens(s: CloudScanT) {
		const local = EDITOR && s.source ? library.inFolder(s.source.folder) : undefined;
		return local ? `/local/${local.id}` : `/scans/${cloud.slugOf(s)}`;
	}

	// The day it was scanned, or the time too.
	function cloudWhen(s: CloudScanT, timeStyle?: 'short') {
		const saved = s.savedAt ? new Date(s.savedAt.replace(' ', 'T')) : null;
		const date = saved && !isNaN(saved.getTime()) ? saved : s.createdAt;
		return date?.toLocaleString(undefined, { dateStyle: 'medium', timeStyle }) ?? '';
	}

	// What it has beyond its points.
	function extras(s: CloudScanT) {
		const b: string[] = [];
		if (s.labels.length > 1) b.push(`${s.labels.length} scans`);
		if (s.mesh) b.push('Walls');
		if (s.markers.length) b.push(`${s.markers.length} marker${s.markers.length > 1 ? 's' : ''}`);
		return b;
	}

	function localBadges(s: ScanT) {
		const b = [KIND_LABEL[s.kind]];
		if (s.scans && s.scans > 1) b.push(`${s.scans} scans`);
		if (s.walls) b.push('Walls');
		if (s.levelled) b.push('Level');
		if (s.markers) b.push(`${s.markers} marker${s.markers > 1 ? 's' : ''}`);
		return b;
	}

	async function setPublic(s: CloudScanT, box: HTMLInputElement) {
		changing = s.id;
		changeError = null;
		try {
			await cloud.update(s.id, { public: box.checked });
		} catch (err) {
			box.checked = s.public; // Svelte sets it only when s.public changes, which it didn't
			changeError = `Couldn't change ${s.name}: ${fbMessage(err)}`;
		} finally {
			changing = null;
		}
	}
</script>

<svelte:head><title>Sightline Scans</title></svelte:head>

{#snippet nothing(what: string)}
	<div class="empty">
		<p class="big">{what}</p>
		<p>Try fewer words or tags.</p>
		<button onclick={() => browse.clear()}>Clear the search and filters</button>
	</div>
{/snippet}

<main
	bind:this={main}
	onscroll={() => {
		browse.scrollTop = main.scrollTop;
		scrolled = main.scrollTop > 0;
	}}
>
	<header class:scrolled>
		<h1>
			<img src="/favicon.svg" alt="" width="34" height="34" />Sightline Scans
			{#if EMULATORS}<span class="emulators">Emulators: test data</span>{/if}
		</h1>
		<div class="find"><SearchBox bind:value={browse.search} /></div>
		<div class="narrow">
			<Filters {present} {counts} found={online.length + here.length} />
			{#if types.length}<TypeBar {types} {counts} />{/if}
		</div>
	</header>

	{#if cloud.scans.length || library.scans.length}
		<div class="summary">
			{#if !EDITOR}
				<p role="status">
					{browse.active ? `${online.length} of ` : ''}{cloud.scans.length} scan{cloud.scans
						.length === 1
						? ''
						: 's'}
				</p>
			{/if}
			<!-- The search has its own ×. -->
			{#if browse.filters.length}
				<div class="chips">
					{#each browse.filters as id (id)}
						<Tag {id} remove onclick={() => browse.toggle(id)} />
					{/each}
					<button class="clear" onclick={() => browse.clear()}>Clear all</button>
				</div>
			{/if}
			<div class="sort"><SortMenu bind:value={browse.sort} /></div>
		</div>
	{/if}

	{#if configured}
		<section class="part">
			{#if EDITOR}
				<h2 class="part-title">Online <span class="n">{online.length}</span></h2>
			{/if}
			{#if cloud.error}
				<Alert title="Can't list the online scans" text={cloud.error} />
			{/if}
			{#if changeError}<Alert title="Not changed" text={changeError} small />{/if}
			{#if !cloud.loaded && !cloud.error}
				<div class="loading"><Loader text="Loading the scans…" /></div>
			{:else if cloud.loaded && !cloud.error && cloud.scans.length === 0}
				<div class="empty">
					<p class="big">Nothing published yet</p>
					{#if account.owner && EDITOR}
						<p>Publish one from <a href="#local">This computer</a>.</p>
					{/if}
				</div>
			{:else if cloud.loaded && online.length === 0 && cloud.scans.length}
				{#if EDITOR}
					<p class="hint">Nothing online matches.</p>
				{:else}
					{@render nothing('No scans match')}
				{/if}
			{/if}

			{#if online.length}
				<ul>
					{#each online as s, i (s.id)}
						{@const { source, card } = cardOf(s)}
						<ScanCard
							href={opens(s)}
							thumb={(card ?? source)?.url}
							sharp={card && source && card.size < source.size ? source.url : null}
							photo={Boolean(s.files.cover)}
							first={i < FIRST}
							name={s.name}
							when={[cloudWhen(s), ...extras(s)].filter(Boolean).join(' · ')}
							whenTitle={cloudWhen(s, 'short')}
							facts={[
								extent(s.view.min, s.view.max),
								pointsText(s.points),
								...(s.files.raw ? [fmtSize(s.files.raw.size)] : [])
							]}
							tags={s.info?.tags}
							ontag={phone.on ? undefined : filterBy}
							flag={s.public ? null : 'Hidden'}
							foot={account.owner && !phone.on}
						>
							{#snippet children()}
								{#if account.owner}
									<label class="toggle" title="Public scans are listed for everyone">
										<input
											type="checkbox"
											checked={s.public}
											disabled={changing === s.id}
											onchange={(e) => setPublic(s, e.currentTarget)}
										/>
										Public
									</label>
									<span class="grow"></span>
									<a href="{opens(s)}#tab=edit">Edit</a>
								{/if}
							{/snippet}
						</ScanCard>
					{/each}
				</ul>
			{/if}
		</section>
	{:else if !EDITOR}
		<Alert title="Can't list the scans" text={NOT_SET_UP} />
	{/if}

	{#if EDITOR}
		<section class="part" id="local">
			<h2 class="part-title">
				This computer <span class="path" title="The library folder">{library.root}</span>
			</h2>
			<div class="kinds" role="group" aria-label="Show">
				{#each KINDS as k (k.kind)}
					<button
						class:on={library.kinds.includes(k.kind)}
						aria-pressed={library.kinds.includes(k.kind)}
						onclick={() => library.toggle(k.kind)}
					>
						{k.label} <span class="n">{library.count(k.kind)}</span>
					</button>
				{/each}
			</div>

			{#if account.editing || here.length}
				<ul>
					{#if account.editing}
						<ScanCard href="/merge" plus name="New scan" when="Merge sessions or drop scan files" />
					{/if}
					{#each here as s (s.id)}
						{@const published = cloud.fromSource(s.folder)}
						<ScanCard
							href={s.viewable ? `/local/${s.id}` : undefined}
							thumb={s.ready && s.key ? tokenUrl(`library/${s.id}/thumb.png?k=${s.key}`) : null}
							placeholder={s.building === 'running' || s.building === 'queued'
								? 'Making the picture…'
								: s.viewable
									? 'Opens in a moment'
									: ''}
							name={s.name}
							title={s.folder}
							when={when(s)}
							facts={[
								...(s.extent ? [localExtent(s.extent)] : []),
								...(s.points !== null ? [pointsText(s.points)] : []),
								fmtSize(s.size)
							]}
							badges={localBadges(s)}
							tags={s.tags}
							ontag={filterBy}
							problem={s.problem}
							foot={Boolean(published) || (configured && s.viewable)}
						>
							{#snippet children()}
								{#if published}
									<a href="/scans/{cloud.slugOf(published)}">
										Published{published.public ? '' : ' (hidden)'} ›
									</a>
								{:else if configured && s.viewable}
									{#if account.owner}
										<a href="/publish/{s.id}">Publish…</a>
									{:else}
										<span class="muted">Not published</span>
									{/if}
								{/if}
							{/snippet}
						</ScanCard>
					{/each}
				</ul>
			{/if}

			{#if library.error}
				<Alert title="Can't list the scans" text={library.error} />
			{:else if library.loaded && library.scans.length === 0}
				<div class="empty">
					<p class="big">No scans here yet</p>
					<p>Processed sessions (./run.sh process) and scans you save show up here.</p>
				</div>
			{:else if library.loaded && here.length === 0}
				{#if browse.active}
					{@render nothing('Nothing on this computer matches')}
				{:else}
					<div class="empty"><p class="big">No scans of these kinds</p></div>
				{/if}
			{/if}
		</section>
	{/if}

	<SiteFooter />
</main>

<style lang="scss">
	@use 'variables' as *;
	@use 'mixins' as *;

	main {
		height: 100%;
		overflow-y: auto;
		padding: 0 32px 24px;

		@include phone {
			padding: 0 16px calc(16px + env(safe-area-inset-bottom));
		}
	}

	// The avatar, fixed in the corner, level with the search.
	:global(html:has(main > header)) {
		--account-top: 24px;
	}

	// The title, the search and the filters stay in reach as the list scrolls.
	header {
		position: sticky;
		top: 0;
		z-index: 2; // over the cards' tags, which are over their links
		display: grid;
		// The last column is the avatar's, fixed over the corner with "Editing" beside it.
		grid-template:
			'title find .' 48px
			'narrow narrow narrow' auto / auto minmax(0, 1fr) 84px;
		align-items: center;
		gap: 16px 40px;
		margin: 0 -32px;
		padding: 18px 32px 16px;
		background: $bg;
		transition: box-shadow 0.2s;

		&.scrolled {
			box-shadow:
				0 1px 0 $line,
				0 10px 24px rgba(0, 0, 0, 0.35);
		}

		h1 {
			grid-area: title;
			display: flex;
			align-items: center;
			gap: 10px;
			font-size: 22px;
			font-weight: 650;
			letter-spacing: -0.02em;
			white-space: nowrap;
		}

		// The title scrolls away (the top is a title's height above the screen).
		@include phone {
			--title: calc(60px + env(safe-area-inset-top));
			top: calc(-1 * var(--title));
			grid-template:
				'title' var(--title)
				'find' 48px
				'narrow' auto / minmax(0, 1fr);
			gap: 0;
			margin: 0 -16px;
			padding: 0 16px 6px;

			h1 {
				padding-top: env(safe-area-inset-top);
				font-size: 24px;
			}
		}
	}

	.find {
		grid-area: find;
		justify-self: center;
		width: min(100%, 640px);

		@include phone {
			width: 100%;
		}
	}

	.narrow {
		grid-area: narrow;
		display: flex;
		align-items: flex-start;
		gap: 8px;

		// One row, scrolled sideways, from edge to edge, fading out at the right to show there's more.
		@include phone {
			margin: 0 -16px;
			padding: 12px 16px 4px;
			overflow-x: auto;
			scrollbar-width: none;
			mask-image: linear-gradient(to left, transparent, #000 40px);
		}
	}

	// The count, what it's narrowed by, and the order. On a phone, what it's narrowed by goes under
	// the other two, which keeps them on one line.
	.summary {
		display: grid;
		grid-template: 'count chips sort' auto / auto minmax(0, 1fr) auto;
		align-items: center;
		gap: 8px 14px;
		min-height: 36px;
		margin-top: 8px;

		@include phone {
			grid-template:
				'count sort' auto
				'chips chips' auto / 1fr auto;
		}

		p {
			grid-area: count;
			margin: 0;
			color: $muted;
		}

		.sort {
			grid-area: sort;
		}
	}

	.chips {
		grid-area: chips;
		display: flex;
		flex-wrap: wrap;
		align-items: center;
		gap: 8px;

		.clear {
			border: 0;
			background: none;
			padding: 4px 8px;
			color: $accent;

			&:hover {
				text-decoration: underline;
			}
		}
	}

	.grow {
		flex: 1;
	}

	.emulators {
		padding: 2px 8px;
		border: 1px dashed $warn;
		border-radius: $radius;
		color: $warn;
		font-size: 12px;
	}

	.path {
		font-size: 12.5px;
		font-weight: 400;
		color: $muted;
		margin-left: 8px;
		font-family: $mono;
	}

	section.part {
		border-top: 0;
		padding: 2px 0 16px;
	}

	.part-title {
		font-size: 18px;
		margin: 14px 0 0;
	}

	.kinds {
		display: flex;
		flex-wrap: wrap;
		gap: 6px;
		margin-top: 8px;

		button {
			padding: 5px 10px;
			border-radius: 16px;
		}
	}

	.n,
	.muted {
		color: $muted;
	}

	.n {
		margin-left: 2px;
		font-weight: 400;
		font-variant-numeric: tabular-nums;
	}

	.loading {
		margin: 48px 0;
	}

	.empty {
		margin: 28px auto;
		max-width: 520px;
		text-align: center;
		color: $muted;
		line-height: 1.5;

		.big {
			font-size: 22px;
			color: $text;
		}
	}

	a {
		color: $accent;
	}

	ul {
		list-style: none;
		padding: 0;
		margin: 14px 0 0;
		display: grid;
		grid-template-columns: repeat(auto-fill, minmax(270px, 1fr));
		gap: 20px;

		@include phone {
			gap: 14px;
		}
	}

	.toggle {
		display: flex;
		align-items: center;
		gap: 6px;
		cursor: pointer;
	}
</style>
