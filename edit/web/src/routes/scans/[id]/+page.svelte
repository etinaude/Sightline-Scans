<script lang="ts">
	// A published scan in the 3D viewer. Its Info is read-only here, for the owner too: it's
	// changed in the editor, where the scan came from.
	import { replaceState } from '$app/navigation';
	import { page } from '$app/state';
	import { onDestroy, untrack } from 'svelte';
	import { account } from '#lib/account.svelte.ts';
	import { cloud, fetchFile } from '#lib/cloud.svelte.ts';
	import Alert from '#lib/components/Alert.svelte';
	import CloudInfo from '#lib/components/CloudInfo.svelte';
	import DownloadButton from '#lib/components/DownloadButton.svelte';
	import MapPlaceholder from '#lib/components/MapPlaceholder.svelte';
	import Markers from '#lib/components/Markers.svelte';
	import Panel from '#lib/components/Panel.svelte';
	import Progress from '#lib/components/Progress.svelte';
	import ScanAbout from '#lib/components/ScanAbout.svelte';
	import ScanEdit from '#lib/components/ScanEdit.svelte';
	import Tools from '#lib/components/Tools.svelte';
	import ViewControls from '#lib/components/ViewControls.svelte';
	import Viewport from '#lib/components/Viewport.svelte';
	import { fmtSize } from '#lib/files.ts';
	import { configured, fbCode, fbMessage, NOT_SET_UP } from '#lib/firebase.ts';
	import { phone } from '#lib/phone.svelte.ts';
	import { openedTab, tabFromUrl, VISITOR_TABS, type TabIdT, type TabT } from '#lib/tabs.ts';
	import { asMarkers, tools } from '#lib/tools.svelte.ts';
	import type { AlertT, CloudScanT } from '#lib/types/types.ts';
	import { view } from '#lib/view.svelte.ts';

	let panelHidden = $state(false);
	let panelWidth = $state(0);
	let scan = $state.raw<CloudScanT | null>(null);
	let error = $state.raw<AlertT | null>(null);
	let missing = $state(false);
	let downloaded = $state(0); // bytes of the view and walls
	let loading = $state(false);
	let opening = 0; // which open() is current: another scan may be opened before one finishes
	// Gone to another page: what's still downloading mustn't be drawn in the next one's view.
	onDestroy(() => opening++);
	let tab = $state<TabIdT>(tabFromUrl('view'));

	// The scan's slug (#lib/slug.ts), or the doc's id in the older addresses.
	let id = $derived(page.params.id ?? '');
	let editing = $derived(account.owner && !phone.on);
	let tabs = $derived<TabT[]>(
		editing
			? [...VISITOR_TABS, { id: 'edit', label: 'Edit' }, { id: 'publish', label: 'Publish' }]
			: scan
				? VISITOR_TABS
				: []
	);
	let shownTab = $derived(tabs.some((t) => t.id === tab) ? tab : 'view');
	let downloadSize = $derived(scan ? scan.files.view.size + (scan.files.mesh?.size ?? 0) : 0);
	let downloadShare = $derived(downloadSize ? Math.min(1, downloaded / downloadSize) : 0);
	// What the map shows until the scan is in.
	let placeholder = $derived.by(() => {
		if (error) return error.title;
		if (missing) return 'No such scan';
		if (!loading) return 'Opening…';
		// On a phone the sheet with the progress bar is folded.
		return phone.on && downloadSize
			? `Downloading… ${Math.round(downloadShare * 100)}%`
			: 'Downloading the scan…';
	});

	$effect(() => account.start());

	$effect(() => {
		const t = shownTab;
		untrack(() => openedTab(t, 'view'));
	});

	// Opened once sign-in is known, and again when the owner signs in or out: a hidden scan is
	// there only for the owner.
	$effect(() => {
		if (!configured) {
			error = { title: "Can't open this scan", text: NOT_SET_UP };
			return;
		}
		const scanId = id;
		account.owner; // read, so this runs again when it changes
		if (account.ready) untrack(() => open(scanId)); // what open() reads mustn't rerun this
	});

	async function open(scanId: string) {
		const mine = ++opening;
		const current = () => mine === opening;
		if (scan && scan.id !== scanId && cloud.slugOf(scan) !== scanId) scan = null;
		error = null;
		missing = false;
		try {
			const s = await cloud.find(scanId);
			if (!current()) return;
			if (!s) {
				missing = true;
				return;
			}
			// An older address, by the doc's id, shows as the scan's own (the same page: nothing
			// reloads, and Back doesn't step through it).
			const slug = cloud.slugOf(s);
			if (slug !== scanId) replaceState(`/scans/${slug}${location.search}${location.hash}`, {});
			const same = scan?.id === s.id && view.header;
			scan = s;
			if (same) return; // signed in or out while looking at it: nothing to load again
			const scope = `cloud:${scanId}`;
			view.setScope(scope, s.levelled ? { up: [0, 0, 1], from: 'saved' } : null);
			const urls = new Map(s.markers.flatMap((m) => m.photos ?? []).map((f) => [f.name, f.url]));
			tools.setScope(scope, false, asMarkers(s.markers), { url: (n) => urls.get(n) ?? '' });
			loading = true;
			downloaded = 0;
			const points = await fetchFile(s.files.view.url, true, (b) => current() && (downloaded = b));
			if (!current()) return;
			view.show({ ...s.view, labels: s.labels }, points, false, s.startView ?? null);
			if (s.mesh && s.files.mesh) {
				const base = downloaded;
				const buf = await fetchFile(
					s.files.mesh.url,
					true,
					(b) => current() && (downloaded = base + b)
				);
				if (!current()) return;
				view.setMesh(s.mesh, buf);
				view.setShow('walls');
			} else {
				view.clearMesh();
			}
		} catch (err) {
			if (!current()) return;
			if (fbCode(err) === 'permission-denied') missing = true;
			else error = { title: "Couldn't open this scan", text: fbMessage(err) };
		} finally {
			if (current()) loading = false;
		}
	}

	// The owner changed it: show the change (labels name the scans in the legend).
	function changed(s: CloudScanT) {
		const labels = s.labels.join('\n') !== scan?.labels.join('\n');
		scan = s;
		if (labels && view.header) view.relabel(s.labels);
	}
</script>

<svelte:head><title>{scan?.name ?? 'Scan'} · Sightline Scans</title></svelte:head>

<Viewport
	inset={panelWidth}
	onerror={(title, text) => (error = { title, text })}
	ontogglepanel={() => (panelHidden = !panelHidden)}
>
	<MapPlaceholder full={panelHidden} busy={!error && !missing} text={placeholder} />
</Viewport>

<!-- Disabled until the scan's details are in; none if there's no scan to download. -->
{#snippet download()}<DownloadButton {scan} />{/snippet}

{#snippet heading()}
	<div class="title">
		<h1>{scan?.name ?? 'Scan'}</h1>
		{#if scan && !scan.public}
			<span class="badge" title="Only you can see it">Hidden</span>
		{/if}
	</div>
	{#if scan}
		<!-- The place, unless it's the name already (scans are named by their place). -->
		<p class="hint">
			{[scan.cave !== scan.name && scan.cave, scan.savedAt?.replace('T', ' ').slice(0, 16)]
				.filter(Boolean)
				.join(' · ')}
		</p>
	{/if}
{/snippet}

<Panel
	bind:hidden={panelHidden}
	bind:width={panelWidth}
	{tabs}
	bind:tab
	{heading}
	footer={scan || (!missing && !error) ? download : undefined}
>
	{#if missing}
		<Alert title="No such scan" text="It may have been deleted, or hidden by its owner." />
	{/if}
	{#if error}
		<Alert title={error.title} text={error.text} />
	{/if}
	{#if loading && scan}
		<section>
			<h2>Downloading</h2>
			<Progress
				progress={downloadShare}
				message={`${fmtSize(downloaded)} of ${fmtSize(downloadSize)}`}
			/>
		</section>
	{/if}

	{#if shownTab === 'view'}
		{#if view.header && scan}
			<ViewControls header={view.header} />
			<Tools />
			{#if tools.markers.length}<Markers />{/if}
		{/if}
	{/if}

	{#if scan && shownTab === 'info'}
		<CloudInfo {scan} />
		<ScanAbout
			merge={scan.merge}
			points={scan.points}
			trims={scan.trims}
			walls={scan.walls}
			levelled={scan.levelled}
			header={view.header}
		/>
	{/if}

	{#if scan && editing}
		<!-- Kept while another tab is open, so details being typed aren't lost. -->
		<div hidden={shownTab !== 'edit'}>
			<ScanEdit {scan} part="edit" onchange={changed} />
		</div>
		{#if shownTab === 'publish'}
			<ScanEdit {scan} part="publish" onchange={changed} />
		{/if}
	{/if}
</Panel>

<style lang="scss">
	@use 'variables' as *;

	.title {
		display: flex;
		align-items: center;
		justify-content: space-between;
		gap: 10px;
	}

	.badge {
		flex: none;
		font-size: 12px;
		padding: 2px 8px;
		border-radius: 10px;
		border: 1px solid $warn;
		color: $warn;
	}
</style>
