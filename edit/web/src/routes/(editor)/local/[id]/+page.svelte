<script lang="ts">
	// A scan on this computer in the 3D viewer. Its view files are made on the server the first
	// time it's opened. Edits are saved as a new scan beside it: the scan itself is never changed.
	import { page } from '$app/state';
	import { onDestroy, untrack } from 'svelte';
	import { goto } from '$app/navigation';
	import { account } from '#lib/account.svelte.ts';
	import {
		api,
		apiJson,
		building,
		buildText,
		message,
		pollBuild,
		scanPhotos,
		tokenUrl
	} from '#lib/api.ts';
	import { cloud } from '#lib/cloud.svelte.ts';
	import Alert from '#lib/components/Alert.svelte';
	import Finish from '#lib/components/Finish.svelte';
	import LocalInfo from '#lib/components/LocalInfo.svelte';
	import MapPage from '#lib/components/MapPage.svelte';
	import Markers from '#lib/components/Markers.svelte';
	import Progress from '#lib/components/Progress.svelte';
	import PublishBar from '#lib/components/PublishBar.svelte';
	import ScanAbout from '#lib/components/ScanAbout.svelte';
	import ScanHeading from '#lib/components/ScanHeading.svelte';
	import Tools from '#lib/components/Tools.svelte';
	import ViewControls from '#lib/components/ViewControls.svelte';
	import { fmtSize } from '#lib/files.ts';
	import { configured } from '#lib/firebase.ts';
	import { session, showPoints, showWalls } from '#lib/session.svelte.ts';
	import {
		NO_PUBLISHING,
		openedTab,
		tabFromUrl,
		VISITOR_TABS,
		type TabIdT,
		type TabT
	} from '#lib/tabs.ts';
	import { asMarkers, tools, type MarkerT } from '#lib/tools.svelte.ts';
	import type { AlertT, BuildT, ScanDetailT } from '#lib/types/types.ts';
	import { view } from '#lib/view.svelte.ts';

	let detail = $state.raw<ScanDetailT | null>(null);
	let build = $state.raw<BuildT | null>(null);
	let error = $state.raw<AlertT | null>(null);
	let shown = $state<string | null>(null); // the scan whose view is showing
	let editFor = $state<string | null>(null); // the scan an edit was started for
	let opening = 0; // which open() is current: another scan may be opened before one finishes
	let tab = $state<TabIdT>(tabFromUrl('view', ['view', 'info', 'edit']));

	let id = $derived(page.params.id ?? '');
	let preparing = $derived(building(build?.state));
	let report = $derived(detail?.report ?? null);
	let merge = $derived(detail?.kind === 'final' ? (report?.merge ?? null) : report);
	const sum = (steps: { removed?: number }[] = []) =>
		steps.reduce((n, t) => n + (t.removed ?? 0), 0);
	let removed = $derived(sum(report?.trims));
	let published = $derived(detail ? cloud.fromSource(detail.folder) : undefined);
	let markers = $derived<MarkerT[]>(asMarkers(detail?.markers_list ?? []));
	let canEdit = $derived(account.editing && shown === id && detail?.id === id);
	// Its edit has started on the server.
	let editing = $derived(canEdit && editFor === id && session.source?.id === id);
	let tabs = $derived<TabT[]>(
		account.editing
			? [
					...VISITOR_TABS,
					{
						id: 'edit',
						label: 'Edit',
						disabled: detail ? !detail.viewable : false,
						title: detail && !detail.viewable ? 'It has no points to edit' : undefined
					},
					{
						id: 'publish',
						label: 'Publish',
						href: `/publish/${id}`,
						disabled: !configured || (detail ? !detail.viewable : false),
						title: configured ? undefined : NO_PUBLISHING
					}
				]
			: detail
				? VISITOR_TABS
				: []
	);
	let shownTab = $derived(tabs.some((t) => t.id === tab) ? tab : 'view');
	let placeholder = $derived.by(() => {
		if (error) return error.title;
		if (preparing) return 'Preparing the view…';
		if (detail && !detail.viewable) return detail.problem ?? 'Nothing to show';
		return 'Opening…';
	});

	$effect(() => {
		const scanId = id;
		untrack(() => open(scanId)); // only a new id opens it again, not what open() reads
	});

	cloud.keepListed();

	$effect(() => {
		const t = shownTab;
		untrack(() => openedTab(t, 'view'));
	});

	// Signed in with the scan showing: its edit starts when Edit is first opened, or carries on
	// from the one in hand (back from the Publish page, say). Signed out, it stops.
	$effect(() => {
		const [scanId, can, wanted] = [id, canEdit, shownTab === 'edit'];
		untrack(() => {
			const inHand = session.source?.id === scanId;
			if (can && editFor !== scanId && (wanted || inHand)) startEditing(scanId);
			else if (!can && editFor) stopEditing();
		});
	});

	// The edit is kept for coming back to; only its steps stop loading into the view. What's still
	// loading or starting mustn't be drawn in the next page's view, or take its tools, either.
	onDestroy(() => {
		session.onScreen = false;
		editFor = null;
		opening++;
	});

	async function open(scanId: string) {
		const mine = ++opening;
		const current = () => mine === opening;
		detail = build = error = null;
		shown = null;
		if (editFor) stopEditing();
		const at = `library/${scanId}`;
		try {
			const d = await apiJson<ScanDetailT>(at);
			if (!current()) return;
			detail = d;
			const scope = `scan:${scanId}`;
			view.setScope(scope, d.level);
			tools.setScope(scope, false, markers, scanPhotos(scanId));
			if (!d.viewable) return;
			if (!d.ready) {
				const ended = await pollBuild(
					await apiJson<BuildT>(`${at}/prepare`, { method: 'POST' }),
					() => apiJson<BuildT>(`${at}/build`),
					{ everyMs: 400, going: current, busy: (b) => (build = b) }
				);
				if (!current()) return;
				build = ended;
				if (ended.state !== 'done') {
					error = { title: "Couldn't prepare this scan", text: ended.error ?? '' };
					return;
				}
			}
			if (!(await showPoints(at, false, current))) return;
			if (d.walls) {
				if (!(await showWalls(at, current))) return;
				view.setShow('walls');
			} else {
				view.clearMesh();
			}
			shown = scanId;
		} catch (err) {
			if (current()) error = { title: "Couldn't open this scan", text: message(err) };
		}
	}

	// The edit gets a scope of its own, for its measurements and levelling. Its markers are the
	// scan's, only shown: they're changed on the Publish page, and a save takes them as they are.
	async function startEditing(scanId: string) {
		editFor = scanId;
		const d = detail;
		if (!d) return;
		const current = () => editFor === scanId;
		try {
			if (!(await session.resume(scanId, current))) await session.edit(d);
			if (!current()) return;
			session.onScreen = true;
			tools.setScope(`edit:${scanId}`, true, markers, scanPhotos(scanId));
		} catch (err) {
			if (current()) {
				editFor = null;
				error = { title: "Couldn't open it for editing", text: message(err) };
			}
		}
	}

	function stopEditing() {
		editFor = null;
		session.onScreen = false;
		session.leaveEdit();
		if (detail) tools.setScope(`scan:${detail.id}`, false, markers, scanPhotos(detail.id));
	}

	async function cancel() {
		await api(`library/${id}/cancel`, { method: 'POST' }).catch(() => {}); // home either way
		goto('/');
	}

	async function reveal() {
		try {
			await api(`library/${id}/reveal`, { method: 'POST' });
		} catch (err) {
			error = { title: "Couldn't open the folder", text: message(err) };
		}
	}
</script>

<svelte:head><title>{detail?.name ?? 'Scan'} · Sightline Scans</title></svelte:head>

{#snippet heading()}<ScanHeading {detail} />{/snippet}

<!-- On every tab, as Download is on the website's. -->
{#snippet publishBar()}
	{#if detail}<PublishBar {detail} {published} />{/if}
{/snippet}

<MapPage
	{placeholder}
	loading={!error && !(detail && !detail.viewable)}
	{tabs}
	bind:tab
	{heading}
	footer={account.editing && configured && detail?.viewable ? publishBar : undefined}
	onerror={(title, text) => (error = { title, text })}
>
	{#if preparing && build}
		<section>
			<Progress progress={build.progress ?? 0} message={buildText(build, 'Preparing the view…')} />
			<div class="buttons"><button onclick={cancel}>Cancel</button></div>
		</section>
	{/if}
	{#if error}
		<Alert title={error.title} text={error.text} />
	{/if}

	{#if shownTab === 'edit'}
		{#if editing && session.stage}
			<Finish stage={session.stage} />
		{:else if canEdit && !error}
			<section><p class="hint">Opening it for editing…</p></section>
		{/if}
	{:else if shownTab === 'info'}
		{#if detail}
			<LocalInfo
				{detail}
				editable={account.editing}
				onchange={(s) => detail && (detail = { ...detail, ...s })}
			/>
			<ScanAbout
				{merge}
				points={detail.points}
				trims={report?.trims?.length ?? 0}
				removed={report?.trims?.length ? removed : null}
				deleted={sum(report?.edits)}
				walls={report?.walls ?? null}
				levelled={detail.levelled}
				header={view.header}
			/>
		{/if}
	{:else if detail}
		{#if editing && session.changed}
			<p class="edited">The view shows your edits: they're not in this scan until saved (Edit).</p>
		{/if}
		{#if view.header}
			<ViewControls header={view.header} />
			<Tools />
			{#if tools.markers.length}<Markers />{/if}
		{/if}

		{#if configured && published}
			<section class="online">
				<a href="/scans/{cloud.slugOf(published)}">
					Published{published.public ? '' : ' (hidden)'} as {published.name} ›
				</a>
			</section>
		{/if}

		<section>
			<details>
				<summary>Files <span class="n">{detail.files.length}</span></summary>
				<ul class="files">
					{#each detail.files as f (f.name)}
						<li>
							<a
								href={tokenUrl(`library/${detail.id}/file/${encodeURIComponent(f.name)}`)}
								download
							>
								{f.name}
							</a>
							<span>{fmtSize(f.size)}</span>
						</li>
					{/each}
				</ul>
				<p class="path">{detail.path}</p>
				<div class="buttons"><button onclick={reveal}>Open folder</button></div>
			</details>
		</section>
	{/if}
</MapPage>

<style lang="scss">
	@use 'variables' as *;
	@use 'mixins' as *;

	.online a {
		display: block;
		overflow: hidden;
		text-overflow: ellipsis;
		white-space: nowrap;
	}

	.edited {
		margin: 0 0 12px;
		font-size: 12.5px;
		line-height: 1.45;
		color: $warn;
	}

	details summary {
		cursor: pointer;
		font-weight: 600;

		.n {
			color: $muted;
			font-weight: 400;
			margin-left: 4px;
		}
	}

	ul.files {
		@include file-list(8px 0);
	}
</style>
