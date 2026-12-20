<script lang="ts">
	// Publish a scan on this computer to the online library. Its copies (every point as LAZ, and a
	// thinned one for the viewer) are made here first and shown in 3D, so they can be checked.
	import { page } from '$app/state';
	import { onDestroy, untrack } from 'svelte';
	import { account } from '#lib/account.svelte.ts';
	import { apiJson, message, scanMarkers, scanPhotos, tokenUrl } from '#lib/api.ts';
	import { cloud, fetchFile, pointsText } from '#lib/cloud.svelte.ts';
	import Alert from '#lib/components/Alert.svelte';
	import MapPlaceholder from '#lib/components/MapPlaceholder.svelte';
	import Markers from '#lib/components/Markers.svelte';
	import Panel from '#lib/components/Panel.svelte';
	import PhotoDrop from '#lib/components/PhotoDrop.svelte';
	import Progress from '#lib/components/Progress.svelte';
	import ScanHeading from '#lib/components/ScanHeading.svelte';
	import Segmented from '#lib/components/Segmented.svelte';
	import Viewport from '#lib/components/Viewport.svelte';
	import { fmtDuration, fmtSize, smallPhoto } from '#lib/files.ts';
	import { configured, fbMessage, NOT_SET_UP } from '#lib/firebase.ts';
	import { INFO_PHOTOS } from '#lib/info.ts';
	import { drafts } from '#lib/info.svelte.ts';
	import { savedId } from '#lib/library.svelte.ts';
	import { PACKED, publisher, recordingSize, type FormT } from '#lib/publish.svelte.ts';
	import {
		cmText,
		estimate,
		SLIDER_MAX,
		SPACING,
		SPACING_MAX,
		SPACING_MIN,
		toSpacing
	} from '#lib/spacing.ts';
	import { session } from '#lib/session.svelte.ts';
	import { openedTab, type TabT } from '#lib/tabs.ts';
	import { asMarkers, tools } from '#lib/tools.svelte.ts';
	import type {
		AlertT,
		CloudFileT,
		CloudScanT,
		InfoAnswerT,
		ManifestT,
		MarkerDetailsT,
		RecordingsT,
		ScanDetailT
	} from '#lib/types/types.ts';
	import { view } from '#lib/view.svelte.ts';
	import { defaultSlider, type CameraT } from '#lib/viewer/viewer.ts';

	// Fewer points than this look coarse online (each is drawn bigger, so not sparse).
	const FEW = 10_000;
	// Pixels across the cover photo at most: a card is a few hundred wide, and the library loads a
	// cover for every scan.
	const COVER_SIZE = 1200;
	const PARTS = [
		{ part: 'small', label: 'Small copy' },
		{ part: 'raw', label: 'Every point' },
		{ part: 'view', label: 'Viewer points' },
		{ part: 'mesh', label: 'Viewer walls' },
		{ part: 'thumb', label: 'Picture' }
	] as const;

	let panelHidden = $state(false);
	let panelWidth = $state(0);
	let detail = $state.raw<ScanDetailT | null>(null);
	let error = $state.raw<AlertT | null>(null);
	let previewError = $state<string | null>(null);
	let form = $state<FormT>({ labels: [], public: true, startView: null, recordings: [] });
	// The raw recordings on this computer (null until listed), and whether to publish those ticked
	// in form.recordings.
	let recs = $state.raw<RecordingsT | null>(null);
	let withRecs = $state(false);
	let opening = 0; // which open() is current: another scan may be opened before one finishes
	let touched = false; // the form was changed here (so isn't filled again)
	let separate = $state(false); // publish as a new scan even though it was published before
	let shownFor = ''; // the manifest the preview is of
	let slid = $state<number | null>(null); // a spacing slid or typed, not yet asked for
	let typed = $state(''); // the spacing box's text
	let typing = false; // the box has focus: what's typed there stays as typed
	let asking: ReturnType<typeof setTimeout> | undefined;

	let id = $derived(page.params.id ?? '');
	let m = $derived(publisher.scanId === id ? publisher.manifest : null);
	let before = $derived(detail ? cloud.fromSource(detail.folder) : undefined);
	let existing = $derived<CloudScanT | null>(separate ? null : (before ?? null));
	// What of the copy online can stay (publisher.kept), for one published before; null until known.
	let kept = $state.raw<Map<string, CloudFileT> | null>(null);
	// The recordings to choose from: those here, then any published with it that aren't any more.
	let recChoices = $derived.by(() => {
		const here = recs?.recordings ?? [];
		const gone = (existing?.recordings ?? [])
			.filter((r) => !here.some((h) => h.id === r.id))
			.map((r) => ({ ...r, folder: '', online: true }));
		return [...here.map((r) => ({ ...r, online: false })), ...gone];
	});
	let picked = $derived(withRecs ? form.recordings : []);
	// The merged scans' names as they go online: one left empty keeps the scan's own.
	let labels = $derived(form.labels.map((l, i) => l.trim() || detail?.labels[i] || ''));
	// What's uploaded: all of it for a new scan; for one published before, only what changed.
	let uploads = $derived.by(() => {
		if (!m || !detail || (existing && !kept)) return null;
		const keep = kept ?? new Map();
		const files: { label: string; size: number }[] = PARTS.flatMap((p) => {
			const f = m.files[p.part];
			return f && !keep.has(p.part) ? [{ label: p.label, size: f.size }] : [];
		});
		for (const p of INFO_PHOTOS) {
			const f = detail[p.local];
			if (f && !keep.has(p.online)) files.push({ label: p.label, size: f.size });
		}
		for (const a of detail.info_files)
			if (!keep.has(`file:${a.name}:${a.size}`)) files.push({ label: a.name, size: a.size });
		const photos = (detail.marker_photos ?? []).filter((p) => !keep.has(`photo:${p.name}`));
		if (photos.length)
			files.push({ label: 'Marker photos', size: photos.reduce((n, p) => n + p.size, 0) });
		for (const id of picked) {
			const r = recs?.recordings.find((l) => l.id === id);
			if (r && !existing?.recordings?.some((o) => o.id === id))
				files.push({ label: `${r.name} (about)`, size: Math.round(recordingSize(r) * PACKED) });
		}
		return files;
	});
	let total = $derived(uploads?.reduce((n, f) => n + f.size, 0) ?? 0);
	// The Publish button's tip: what's uploaded, file by file.
	let contents = $derived(
		uploads &&
			[
				uploads.map((f) => `${f.label} ${fmtSize(f.size)}`).join(' · '),
				existing && 'the rest is online already'
			]
				.filter(Boolean)
				.join('; ')
	);
	let deleting = $state(false);
	let deleteError = $state.raw<AlertT | null>(null);
	let coverBusy = $state(false);
	let coverError = $state<string | null>(null);
	let cover = $derived(
		detail?.info_cover
			? tokenUrl(`library/${detail.id}/info/cover?v=${detail.info_cover.modified}`)
			: null
	);
	let preparing = $derived(publisher.scanId === id && publisher.stage === 'preparing');
	let uploading = $derived(publisher.stage === 'uploading');
	let done = $derived(publisher.scanId === id && publisher.stage === 'done');
	let tabs = $derived<TabT[]>([
		{ id: 'view', label: 'View', href: `/local/${id}` },
		{ id: 'info', label: 'Info', href: `/local/${id}#tab=info` },
		{ id: 'edit', label: 'Edit', href: `/local/${id}#tab=edit`, disabled: !account.editing },
		{ id: 'publish', label: 'Publish' }
	]);
	// This scan's edit, if one is in hand: saved as a new scan (which is what to publish), or not.
	let edit = $derived.by(() => {
		if (session.source?.id !== id) return null;
		const s = session.job.saved;
		if (s) return { saved: savedId(s.dir) };
		return session.changed ? { saved: null } : null;
	});
	// The spacing shown as chosen: the one used once the copies are made; and as slid meanwhile.
	let spacing = $derived(m ? m.spacing : publisher.scanId === id ? publisher.spacing : SPACING);
	let shownSpacing = $derived(slid ?? spacing);
	let counts = $derived(new Map(m?.options.map((o) => [o.spacing, o.points]) ?? []));
	let capNote = $derived(m ? overNote(m, publisher.spacing) : null);
	// The counts made last, kept while other copies are made, to estimate from as it's slid.
	let options = $state.raw<{ list: ManifestT['options']; points: number; max: number } | null>(
		null
	);
	// The spacing to say about how many points it keeps: as slid or typed, or while it's made.
	let estimating = $derived(slid ?? (preparing ? publisher.spacing : null));
	let guess = $derived(
		estimating !== null && options ? estimate(options.list, estimating, options.points) : null
	);
	let coarse = $derived(
		m !== null &&
			m.smallPoints < FEW &&
			m.options.some((o) => o.spacing < m.spacing && o.points > m.smallPoints)
	);
	// Just published (and changed since): not until the online list has it, or an update would
	// publish it again as a new scan.
	let listed = $derived(!publisher.published || separate || Boolean(before));
	// Not while markers are changing: what's published is them as kept.
	let canPublish = $derived(
		account.owner &&
			Boolean(m) &&
			listed &&
			!uploading &&
			!preparing &&
			!tools.adding &&
			!tools.saving
	);

	// Opened while another scan was uploading: its copies are made once that ends, unless it failed
	// (that's said below, so it isn't lost by going on with this one).
	$effect(() => {
		const stage = publisher.stage;
		if (detail?.id === id && publisher.scanId !== id && stage !== 'uploading' && stage !== 'failed')
			untrack(() => publisher.prepare(id, startSpacing(before)));
	});

	$effect(() => {
		if (m) options = { list: m.options, points: m.points, max: m.smallMax };
	});

	const boxText = (cm: number) => String(Number(cm.toFixed(1)));

	// The box shows the spacing, but not over what's being typed in it.
	$effect(() => {
		const text = boxText(shownSpacing);
		if (!typing) typed = text;
	});

	$effect(() => account.start());

	// Markers are changed here, signed in to edit.
	$effect(() => {
		const can = account.editing;
		untrack(() => openedTab('publish', 'publish', can));
	});

	$effect(() => {
		if (configured && account.ready && (!cloud.loaded || cloud.asOwner !== account.owner))
			cloud.refresh();
	});

	$effect(() => {
		const scanId = id;
		untrack(() => open(scanId));
	});

	async function open(scanId: string) {
		const mine = ++opening;
		const current = () => mine === opening;
		detail = null;
		error = null;
		shownFor = ''; // another scan's preview still downloading isn't this one's
		previewError = null;
		deleteError = null;
		separate = false;
		slid = null;
		options = null;
		touched = false;
		if (!configured) {
			error = { title: "Can't publish", text: NOT_SET_UP };
			return;
		}
		try {
			await drafts.flush(scanId); // its Info as just changed is what's published
			if (!current()) return;
			if (drafts.dirty(scanId)) {
				// The last save failed: what would go online is the Info before it, which may show
				// where the entrance is after it was hidden.
				error = {
					title: "The Info isn't saved",
					text: 'Save it on the Info tab (it says why it failed), then come back to publish.'
				};
				return;
			}
			const [d, r] = await Promise.all([
				apiJson<ScanDetailT>(`library/${scanId}`),
				// Not being able to list them shouldn't stop it being published.
				apiJson<RecordingsT>(`library/${scanId}/recordings`).catch((): RecordingsT => ({
					recordings: [],
					linked: []
				}))
			]);
			if (!current()) return;
			recs = r;
			if (!d.viewable) {
				error = { title: "This scan can't be published", text: d.problem ?? 'It has no points.' };
				return;
			}
			detail = d;
			fill(d, cloud.fromSource(d.folder) ?? null);
			const scope = `publish:${scanId}`;
			view.setScope(scope, d.level);
			// Its markers are placed here, as they go online with it. They're kept in its folder as
			// they change (unless it can't be written to), and published as kept.
			const kept = (k: MarkerDetailsT) => {
				if (detail?.id !== scanId) return;
				detail = { ...detail, ...k };
				changed();
			};
			tools.setScope(
				scope,
				false,
				asMarkers(d.markers_list),
				d.info_writable ? scanMarkers(scanId, kept) : scanPhotos(scanId)
			);
			// The copies made earlier in this tab, at the spacing they were made at, or the one it was
			// published at.
			chosen = publisher.scanId === scanId;
			spacingFrom = before?.id ?? null;
			const cm = chosen ? publisher.spacing : startSpacing(before);
			// Published before in this tab: ready again, to publish what's changed since.
			const stage = publisher.stage;
			if (publisher.scanId !== scanId || stage === 'idle' || stage === 'failed' || stage === 'done')
				publisher.prepare(scanId, cm);
		} catch (err) {
			if (current()) error = { title: "Couldn't open this scan", text: message(err) };
		}
	}

	// The form starts from what was published before (the merged scans' names may have been
	// changed online since), or from the scan's own report. The rest is its Info's. Its raw
	// recordings are published only if they were before, those it was made from ticked otherwise.
	function fill(d: ScanDetailT, published: CloudScanT | null) {
		const online = published?.recordings?.map((r) => r.id) ?? [];
		form = {
			labels: [...(published?.labels.length === d.labels.length ? published.labels : d.labels)],
			public: published?.public ?? true,
			startView: published?.startView ?? null,
			recordings: online.length ? online : [...(recs?.linked ?? [])]
		};
		withRecs = online.length > 0;
	}

	// Ticked or not, kept in the list's order (as they were recorded), which the zip's README keeps.
	function pick(recId: string, on: boolean) {
		edited();
		const ids = new Set(form.recordings);
		if (on) ids.add(recId);
		else ids.delete(recId);
		form.recordings = recChoices.map((r) => r.id).filter((i) => ids.has(i));
	}

	// When a recording started, from its id (ns since 1970).
	const started = (recId: string) =>
		new Date(Number(recId.slice(0, -6))).toLocaleString(undefined, {
			dateStyle: 'medium',
			timeStyle: 'short'
		});

	// Fill again once the online list arrives, unless something was changed already.
	let filledFrom: string | null = null;
	$effect(() => {
		if (!detail || !before || filledFrom === before.id) return;
		filledFrom = before.id;
		if (!touched) fill(detail, before);
	});

	// The spacing a scan was published at (older scans have a percentage instead: the default).
	const startSpacing = (s: CloudScanT | undefined) =>
		s?.spacing && toSpacing(s.spacing) === s.spacing ? s.spacing : SPACING;

	// Likewise start again from the spacing it was published at, unless one was chosen.
	let chosen = false; // a spacing was chosen here (or earlier in this tab)
	let spacingFrom: string | null = null;
	$effect(() => {
		if (!detail || !before || spacingFrom === before.id) return;
		spacingFrom = before.id;
		const cm = startSpacing(before);
		if (chosen || cm === publisher.spacing || cm === m?.spacing) return;
		if (publisher.stage === 'preparing' || publisher.stage === 'ready') untrack(() => restart(cm));
	});

	async function restart(cm: number) {
		if (publisher.stage === 'preparing') await publisher.cancelPrepare();
		if (publisher.scanId === id && !chosen) publisher.prepare(id, cm);
	}

	// Show the thinned copy as it will be seen online.
	$effect(() => {
		const manifest = m;
		if (!manifest || !detail) return;
		const asked = publisher.spacing; // the copies are named by the spacing asked for
		const key = `${id}:${asked}:${manifest.spacing}:${manifest.smallPoints}`;
		if (key === shownFor) return;
		shownFor = key;
		preview(id, asked, key);
	});
	// Gone to another page: what's still opening or downloading mustn't be shown in its view, and a
	// spacing still to be asked for isn't this scan's any more.
	onDestroy(() => {
		opening++;
		shownFor = '';
		clearTimeout(asking);
	});

	async function preview(scanId: string, asked: number, key: string) {
		const manifest = m;
		if (!manifest) return;
		const current = () => key === shownFor && scanId === id; // not another's, asked for since
		previewError = null;
		try {
			const at = (f: string) => tokenUrl(`library/${scanId}/publish/${f}?spacing=${asked}`);
			const points = await fetchFile(at('view.bin.gz'), true);
			if (!current()) return;
			// Another spacing keeps the camera, but its points are drawn the size the website draws
			// them, from this copy's own spacing.
			const again = view.header !== null;
			view.pointSize = defaultSlider(manifest.view.spacing);
			view.show({ ...manifest.view, labels }, points, again, form.startView);
			if (manifest.mesh) {
				const mesh = await fetchFile(at('mesh.bin.gz'), true);
				if (!current()) return;
				view.setMesh(manifest.mesh, mesh);
				if (!again) view.setShow('walls'); // as the website opens it
			} else view.clearMesh();
		} catch (err) {
			if (current()) previewError = message(err);
		}
	}

	// Renaming the merged scans shows in the legend straight away.
	$effect(() => {
		const names = labels;
		untrack(() => {
			if (view.header && names.length === view.header.labels.length) view.relabel(names);
		});
	});

	// Where the view opens online: the preview's camera as it is now, or null for the whole scan.
	function setStart(c: CameraT | null) {
		form.startView = c;
		edited();
	}

	// Something that goes online changed: once published, it can be published again.
	function changed() {
		if (publisher.scanId === id) publisher.edited();
	}

	// The form changed, so it isn't filled again from the online copy.
	function edited() {
		touched = true;
		changed();
	}

	async function chooseSpacing(cm: number) {
		if ((cm === publisher.spacing || cm === m?.spacing) && publisher.stage !== 'failed') return;
		chosen = true;
		if (view.showing === 'walls') view.setShow('points'); // the spacing changes the points
		if (publisher.stage === 'preparing') await publisher.cancelPrepare();
		publisher.prepare(id, cm);
	}

	// Slid or typed: shown at once, with about how many points it keeps; asked for once it rests
	// (let go, or stopped typing), as each one is a new set of copies to make.
	function slide(cm: number, wait = 0) {
		const s = toSpacing(cm);
		if (s === null) return;
		slid = s;
		clearTimeout(asking);
		asking = setTimeout(ask, wait);
	}

	function ask() {
		clearTimeout(asking);
		if (slid === null) return;
		const cm = slid;
		chooseSpacing(cm).finally(() => {
			if (slid === cm) slid = null;
		});
	}

	function typedSpacing(final: boolean) {
		const cm = toSpacing(parseFloat(typed.replace(',', '.')));
		if (cm === null) {
			if (final) typed = boxText(shownSpacing); // back to what it is
			return;
		}
		if (final) {
			slide(cm);
			typed = String(cm);
		} else slid = cm; // the estimate follows the typing; Enter or leaving the box asks
	}

	// Why the spacing asked for wasn't used: it'd keep more points than the viewer handles well.
	function overNote(m: ManifestT, asked: number): string | null {
		if (m.spacing === asked) return null;
		const n = counts.get(asked);
		return `${cmText(asked)} keeps ${n ? pointsText(n) : 'too many points'}, over the viewer's ${m.smallMax / 1e6} M: using ${cmText(m.spacing)}.`;
	}

	// "13,131", "1.8 M".
	const short = (n: number) => (n >= 1e6 ? `${(n / 1e6).toFixed(1)} M` : n.toLocaleString());

	// Which of the copy online can stay, worked out again as the copies or the Info change.
	$effect(() => {
		const [d, manifest, online] = [detail, m, existing];
		kept = null;
		if (!d || !manifest || !online) return;
		let current = true;
		publisher.kept(d, manifest, online).then(
			(k) => current && (kept = k),
			() => current && (kept = new Map()) // can't tell: all of it is uploaded
		);
		return () => (current = false);
	});

	async function removeOnline() {
		const online = before;
		if (!online) return;
		const ok = confirm(
			`Delete "${online.name}" from the online library? Its files there are deleted too. The scan on this computer isn't touched.`
		);
		if (!ok) return;
		deleting = true;
		deleteError = null;
		try {
			await cloud.remove(online.id);
			publisher.unpublished(online.id);
		} catch (err) {
			// cloud.remove() deletes the document first: if that went, the scan is off the library
			// and only some of its files were left behind.
			if (cloud.scans.some((s) => s.id === online.id))
				deleteError = { title: 'Not deleted', text: fbMessage(err) };
			else {
				publisher.unpublished(online.id);
				deleteError = {
					title: 'Some of its files were left',
					text: `It's off the online library, but not all its files were deleted: what's left is in Storage under scans/${online.id}/.\n${fbMessage(err)}`
				};
			}
		} finally {
			deleting = false;
		}
	}

	// Saved in the scan's folder at once, like the Info tab's photo: publishing sends it from there.
	async function setCover(file: File | null) {
		const scanId = id;
		coverBusy = true;
		coverError = null;
		try {
			const req = file
				? { method: 'PUT', blob: await smallPhoto(file, COVER_SIZE) }
				: { method: 'DELETE' };
			const state = await apiJson<InfoAnswerT>(`library/${scanId}/info/cover`, req);
			if (detail?.id === scanId) {
				detail = { ...detail, ...state };
				changed();
			}
		} catch (err) {
			coverError = message(err);
		} finally {
			coverBusy = false;
		}
	}

	function publish() {
		if (!detail) return;
		publisher.publish(
			detail,
			{ ...form, labels, recordings: picked },
			separate,
			recs?.recordings ?? []
		);
	}
</script>

<svelte:head><title>Publish {detail?.name ?? ''} · Sightline Scans</title></svelte:head>

<Viewport
	inset={panelWidth}
	onerror={(title, text) => (error = { title, text })}
	ontogglepanel={() => (panelHidden = !panelHidden)}
>
	<MapPlaceholder
		full={panelHidden}
		busy={!error}
		text={error ? error.title : preparing ? 'Making the copies…' : 'Opening…'}
	/>
</Viewport>

{#snippet heading()}<ScanHeading {detail} />{/snippet}

<!-- Publishing, pinned to the panel's foot like the website's Download scan. -->
{#snippet footer()}
	{#if uploading}
		<div class="busy">
			<div>
				{#if publisher.compressing}
					<Progress
						progress={publisher.compressing.progress}
						message="Compressing the raw recording {publisher.compressing.name}…"
					/>
				{:else}
					<Progress
						progress={publisher.total ? publisher.sent / publisher.total : 0}
						message="Uploading {publisher.scanId === id
							? ''
							: 'another scan, '}{publisher.current || '…'}: {fmtSize(publisher.sent)} of {fmtSize(
							publisher.total
						)}"
					/>
				{/if}
			</div>
			<button onclick={() => publisher.cancelUpload()}>Cancel</button>
		</div>
	{:else if publisher.stage === 'failed' && publisher.scanId !== id}
		<p class="error" role="alert">Another scan's upload stopped: {publisher.error}</p>
		<button class="primary" onclick={() => publisher.prepare(id, startSpacing(before))}>
			Publish this scan instead
		</button>
	{:else if done && publisher.published}
		<a class="button go" href="/scans/{publisher.slug}">
			<svg viewBox="0 0 24 24" width="18" height="18" aria-hidden="true">
				<path d="M5 12.5l4.5 4.5L19 7.5" />
			</svg>
			<span>Published</span>
			<span class="size">Open it online ›</span>
		</a>
	{:else if !account.owner}
		<button class="primary" disabled={account.busy} onclick={() => account.signIn()}>
			{@render upArrow()}
			<span>Sign in to publish</span>
		</button>
	{:else}
		<button class="primary" disabled={!canPublish} title={contents} onclick={publish}>
			{@render upArrow()}
			<span>
				{publisher.stage === 'failed' && m
					? 'Try again'
					: existing
						? 'Update the online copy'
						: 'Publish'}
			</span>
			<span class="size">
				{!uploads ? '' : uploads.length ? fmtSize(total) : 'nothing to upload'}
			</span>
		</button>
		{#if publisher.stage === 'failed' && publisher.error && m}
			<p class="error" role="alert">Not published: {publisher.error}</p>
		{/if}
	{/if}
{/snippet}

{#snippet upArrow()}
	<svg viewBox="0 0 24 24" width="18" height="18" aria-hidden="true">
		<path d="M12 16V4M7 9l5-5 5 5M5 20h14" />
	</svg>
{/snippet}

<Panel
	bind:hidden={panelHidden}
	bind:width={panelWidth}
	{tabs}
	tab="publish"
	{heading}
	footer={detail ? footer : undefined}
>
	{#if edit}
		<section>
			{#if edit.saved}
				<p class="note">
					Your edit is saved as <a href="/publish/{edit.saved}">a new scan</a>: publish that to put
					it online.
				</p>
			{:else}
				<p class="note warn">
					Unsaved edits aren't published: save them in <a href="/local/{id}#tab=edit">Edit</a> first.
				</p>
			{/if}
		</section>
	{/if}

	{#if error}
		<Alert title={error.title} text={error.text} />
	{/if}

	{#if detail}
		<section>
			<h2 id="spacing-label">Points shown online</h2>
			<div class="spacing">
				<input
					type="range"
					min={SPACING_MIN}
					max={SLIDER_MAX}
					step="0.5"
					aria-labelledby="spacing-label"
					aria-valuetext="One point every {cmText(shownSpacing)}"
					disabled={uploading}
					value={Math.min(shownSpacing, SLIDER_MAX)}
					oninput={(e) => (slid = toSpacing(e.currentTarget.valueAsNumber))}
					onchange={(e) => slide(e.currentTarget.valueAsNumber, 400)}
				/>
				<label class="cm">
					<input
						type="text"
						inputmode="decimal"
						aria-label="Point spacing in centimetres"
						title="{SPACING_MIN} to {SPACING_MAX} cm, to the millimetre"
						disabled={uploading}
						bind:value={typed}
						onfocus={() => (typing = true)}
						oninput={() => typedSpacing(false)}
						onkeydown={(e) => {
							if (e.key === 'Enter') typedSpacing(true);
							if (e.key === 'Escape') {
								slid = null;
								typed = boxText(spacing);
							}
						}}
						onblur={() => {
							typing = false;
							typedSpacing(true);
						}}
					/>
					cm
				</label>
			</div>
			{#if guess !== null && options && estimating !== m?.spacing}
				<p class={guess > options.max ? 'note warn' : 'hint'}>
					About {short(guess)} points{guess > options.max
						? `: over the viewer's ${options.max / 1e6} M`
						: ''}
				</p>
			{/if}
			{#if preparing}
				<Progress
					progress={publisher.build?.progress ?? 0}
					message={publisher.build?.state === 'queued'
						? 'Waiting for another scan to finish…'
						: (publisher.build?.log ?? 'Starting…')}
				/>
				<div class="buttons"><button onclick={() => publisher.cancelPrepare()}>Cancel</button></div>
			{:else if m && (slid ?? m.spacing) === m.spacing}
				<p class="hint">Keeps {short(m.smallPoints)} of {short(m.points)} points</p>
				{#if capNote}<p class="note warn">{capNote}</p>{/if}
				{#if coarse}
					<p class="note">Only {m.smallPoints.toLocaleString()} points: may look coarse online.</p>
				{/if}
				{#if previewError}<Alert title="Couldn't show it" text={previewError} small />{/if}
			{:else if publisher.scanId === id && publisher.stage === 'failed' && !uploading}
				<Alert title="Couldn't make the copies" text={publisher.error ?? ''} small />
				<div class="buttons">
					<button onclick={() => publisher.prepare(id, publisher.spacing)}>Try again</button>
				</div>
			{/if}
		</section>

		<section>
			{#if before}
				<p class="note">Published as <a href="/scans/{cloud.slugOf(before)}">{before.name}</a></p>
				<label class="check">
					<input type="checkbox" bind:checked={separate} disabled={uploading} onchange={changed} />
					Publish as a separate new scan
				</label>
			{/if}
			{#if form.labels.length > 1}
				<p class="sub">Merged from</p>
				{#each form.labels as _, i (i)}
					<input
						type="text"
						class="label"
						maxlength="120"
						aria-label="Name of scan {i + 1}"
						bind:value={form.labels[i]}
						oninput={edited}
						disabled={uploading}
					/>
				{/each}
			{/if}
			<p class="sub">Who sees it</p>
			<Segmented
				label="Who sees it"
				options={[
					{ value: 'public', label: 'Public', title: 'Listed for everyone', disabled: uploading },
					{ value: 'hidden', label: 'Hidden', title: 'Only you see it', disabled: uploading }
				]}
				value={form.public ? 'public' : 'hidden'}
				onselect={(v) => {
					form.public = v === 'public';
					edited();
				}}
			/>
		</section>

		<section>
			<h2>Start view</h2>
			<p class="hint gap">
				{form.startView
					? 'Online, its 3D view opens where you set it.'
					: 'Online, its 3D view opens on the whole scan. To open it elsewhere, move the view here and use it.'}
			</p>
			<div class="buttons">
				<button disabled={!view.header || uploading} onclick={() => setStart(view.camera())}>
					Use this view
				</button>
				{#if form.startView}
					{@const start = form.startView}
					<button disabled={!view.header} onclick={() => view.setCamera(start)}>Go to it</button>
					<button disabled={uploading} onclick={() => setStart(null)}>Whole scan</button>
				{/if}
			</div>
		</section>

		{#if recs}
			<section>
				<h2>Raw recordings</h2>
				<p class="hint gap">
					The lidar's data as it was recorded, before any mapping, for others to map again. Large
					even compressed (about half), and in every download of the scan.
				</p>
				{#if recChoices.length}
					<label class="check">
						<input type="checkbox" bind:checked={withRecs} disabled={uploading} onchange={edited} />
						Publish the raw recordings
					</label>
					{#if withRecs}
						{#if !recs.linked.length && !existing?.recordings?.length}
							<p class="hint">Tick those it was made from.</p>
						{/if}
						<ul class="recs">
							{#each recChoices as r (r.id)}
								<li>
									<label class="check" title={r.folder || 'Online only: not on this computer'}>
										<input
											type="checkbox"
											checked={form.recordings.includes(r.id)}
											disabled={uploading}
											onchange={(e) => pick(r.id, e.currentTarget.checked)}
										/>
										<span class="name">{r.name}</span>
										<span class="about">
											{[
												started(r.id),
												r.duration_s !== null && fmtDuration(r.duration_s),
												fmtSize(recordingSize(r)),
												r.online && 'online only'
											]
												.filter(Boolean)
												.join(' · ')}
										</span>
									</label>
								</li>
							{/each}
						</ul>
					{/if}
				{:else}
					<p class="hint">No recordings (ROS 2 bags) were found in the scans folder.</p>
				{/if}
			</section>
		{/if}

		{#if account.editing || cover}
			<section>
				<h2>Cover photo</h2>
				<p class="hint gap">
					Shown on its card in the online library, in place of the view from above.
				</p>
				<PhotoDrop
					photo={cover}
					label="Cover photo"
					alt="The cover of {detail.name}"
					busy={coverBusy}
					disabled={!account.editing || !detail.info_writable || coverBusy || uploading}
					onchoose={(f) => f && setCover(f)}
					onremove={() => setCover(null)}
				/>
				{#if coverError}<Alert title="Cover photo not saved" text={coverError} small />{/if}
			</section>
		{/if}

		{#if tools.canMark || tools.markers.length}
			<Markers />
		{/if}

		<!-- The error stays once the scan is off the library, when some of its files were left. -->
		{#if (before && account.owner) || deleteError}
			<section>
				{#if before && account.owner}
					<h2>Delete online</h2>
					<p class="hint gap">
						Takes {before.name} and its files out of the online library. This scan, on this computer,
						isn't touched.
					</p>
					<button class="danger" disabled={deleting || uploading} onclick={removeOnline}>
						{deleting ? 'Deleting…' : 'Delete from the online library'}
					</button>
				{/if}
				{#if deleteError}<Alert title={deleteError.title} text={deleteError.text} small />{/if}
			</section>
		{/if}
	{/if}
</Panel>

<style lang="scss">
	@use 'variables' as *;
	@use 'mixins' as *;

	.primary,
	.go {
		@include footer-button;
	}

	.go {
		text-decoration: none;

		svg {
			color: $ok;
		}
	}

	.busy {
		@include footer-busy;
	}

	.error {
		@include footer-error;
	}

	.warn {
		color: $warn;
	}

	.spacing {
		display: flex;
		align-items: center;
		gap: 10px;

		input[type='range'] {
			flex: 1;
			min-width: 0;
		}

		.cm {
			display: flex;
			align-items: center;
			gap: 5px;
			font-size: 13px;
			color: $muted;

			input {
				width: 58px;
				padding: 4px 6px;
				text-align: right;
				font-variant-numeric: tabular-nums;
				color: $text;
			}
		}
	}

	.spacing + .hint {
		margin-top: 6px;
	}

	.gap {
		margin: 0 0 10px;
	}

	.check {
		display: flex;
		align-items: center;
		gap: 6px;
		margin-top: 6px;
		font-size: 13px;
	}

	.recs {
		margin: 4px 0 0;
		padding: 0;
		list-style: none;

		.name {
			overflow: hidden;
			text-overflow: ellipsis;
			white-space: nowrap;
		}

		.about {
			margin-left: auto;
			flex-shrink: 0;
			color: $muted;
			font-size: 12px;
			font-variant-numeric: tabular-nums;
		}
	}
</style>
