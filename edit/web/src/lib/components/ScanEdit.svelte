<script lang="ts">
	// The owner's changes to a published scan, in its Edit tab or its Publish tab. Each change is
	// saved to the online library at once. One for both tabs, kept while another is open: what's
	// being typed isn't lost, an upload goes on, and Delete waits for it.
	import { goto } from '$app/navigation';
	import { onDestroy } from 'svelte';
	import { cloud } from '#lib/cloud.svelte.ts';
	import Alert from '#lib/components/Alert.svelte';
	import Progress from '#lib/components/Progress.svelte';
	import Segmented from '#lib/components/Segmented.svelte';
	import { disposition, extOf, takeFiles } from '#lib/files.ts';
	import { fmtSize } from '#lib/format.ts';
	import { fbMessage } from '#lib/firebase.ts';
	import { thumbFromFile, thumbFromView } from '#lib/images.ts';
	import { library } from '#lib/library.svelte.ts';
	import { EDITOR, SITE } from '#lib/mode.ts';
	import type { TabIdT } from '#lib/tabs.ts';
	import type { AlertT, CloudFileT, CloudScanT } from '#lib/types/types.ts';
	import { sendFile, uploadFolder } from '#lib/upload.ts';
	import { view } from '#lib/view.svelte.ts';

	let {
		scan,
		tab,
		onchange
	}: {
		scan: CloudScanT;
		tab: TabIdT; // the panel's: shows only in 'edit' and 'publish'
		onchange: (s: CloudScanT) => void;
	} = $props();

	type PartT = keyof CloudScanT['files'];

	const RAW_TYPES: Record<string, string> = {
		'.laz': 'application/vnd.laszip',
		'.las': 'application/vnd.las',
		'.pcd': 'application/octet-stream',
		'.ply': 'application/octet-stream'
	};
	// The viewer's points and the small copy are what the scan is shown and downloaded as, so they
	// stay; the rest it can do without.
	const FILES: { part: PartT; label: string; gone?: string }[] = [
		{ part: 'small', label: 'Small copy (download)' },
		{
			part: 'raw',
			label: 'Every point (download)',
			gone: 'Nobody can then download every point, only the small copy.'
		},
		{ part: 'view', label: 'Points for the viewer' },
		{ part: 'mesh', label: 'Walls for the viewer', gone: 'The viewer then shows only the points.' },
		{
			part: 'thumb',
			label: 'Picture',
			gone: 'The list then shows the scan without a picture.'
		}
	];

	let names = $state<string[]>([]); // the merged scans', as typed
	let busy = $state<string | null>(null); // what's being saved
	let error = $state<(AlertT & { tab: TabIdT }) | null>(null); // shown in the tab it's from
	let saved = $state(false);
	let upload = $state<{ part: 'raw' | 'thumb'; progress: number } | null>(null);
	let uploadTask: { cancel(): boolean } | null = null;
	let left = false; // the page went on to another scan, or away
	onDestroy(() => {
		left = true;
		uploadTask?.cancel();
	});

	// To find the one it was published from.
	$effect(() => {
		if (tab === 'publish') library.load();
	});

	// Filled once: another scan is another ScanEdit (the page drops this one first).
	reset();
	function reset() {
		names = [...scan.labels];
		error = null;
	}

	let labels = $derived(names.map((n, i) => n.trim() || scan.labels[i]));
	let dirty = $derived(labels.join('\n') !== scan.labels.join('\n'));
	let source = $derived(library.sourceOf(scan));

	// Do something to the scan as it is now: once the page has gone on, `scan` is another one.
	async function run(what: string, job: (s: CloudScanT) => Promise<void>, failed = 'Not saved') {
		const [s, from] = [scan, tab];
		busy = what;
		error = null;
		saved = false;
		try {
			cloud.checkNotPublishing(scan.id);
			await job(s);
		} catch (err) {
			error = { tab: from, title: failed, text: fbMessage(err) };
		} finally {
			busy = null;
		}
	}

	function changed(s: CloudScanT) {
		cloud.put(s);
		if (!left) onchange(s);
	}

	const setPublic = (value: boolean) =>
		run('visibility', async (s) => {
			await cloud.update(s.id, { public: value });
			changed({ ...s, public: value });
		});

	const save = () =>
		run('details', async (s) => {
			const edit = { labels };
			await cloud.update(s.id, edit);
			changed({ ...s, ...edit });
			saved = true;
		});

	const remove = () => {
		const ok = confirm(
			`Delete "${scan.name}" from the online library? Its files there are deleted too. Copies on computers aren't touched.`
		);
		if (!ok) return;
		return run(
			'delete',
			async (s) => {
				const filesLeft = await cloud.remove(s.id);
				if (filesLeft) error = { tab: 'publish', ...filesLeft };
				else if (!left) goto('/');
			},
			'Not deleted'
		);
	};

	// Put a new file in place of one of the scan's (or where it had none). It goes in an upload
	// folder of its own, so links to the old one never give the new.
	async function replace(
		s: CloudScanT,
		part: 'raw' | 'thumb',
		blob: Blob,
		name: string,
		contentType: string
	) {
		let file: CloudFileT;
		try {
			file = await sendFile(
				`${uploadFolder(s.id)}/${name}`,
				blob,
				// Downloads are saved under the scan's name; the picture is only ever shown.
				{
					contentType,
					contentDisposition: part === 'raw' ? disposition(s.name, name) : undefined
				},
				(sent) => upload && (upload.progress = sent / Math.max(1, blob.size)),
				(task) => {
					uploadTask = task;
					if (left) task.cancel();
					upload = { part, progress: 0 };
				}
			);
		} finally {
			uploadTask = null;
			upload = null;
		}
		changed(await cloud.change(s, {}, { [part]: file }));
	}

	// The full-resolution copy from another file (say one processed elsewhere).
	async function replaceRaw(e: Event & { currentTarget: HTMLInputElement }) {
		const [file] = takeFiles(e.currentTarget);
		if (!file) return;
		const ext = extOf(file.name);
		if (!RAW_TYPES[ext]) {
			error = {
				tab,
				title: 'Not saved',
				text: 'That kind of file can’t be the full copy: use LAZ, LAS, PCD or PLY.'
			};
			return;
		}
		await run('raw', (s) => replace(s, 'raw', file, `raw${ext}`, RAW_TYPES[ext]));
	}

	// The picture from the 3D view as it is now (where the panel isn't).
	const pictureFromView = () =>
		run('thumb', async (s) => {
			if (!view.viewer) throw new Error('The scan isn’t showing yet.');
			const pic = await thumbFromView(view.viewer.capture());
			await replace(s, 'thumb', pic.blob, pic.name, pic.blob.type);
		});

	async function pictureFromFile(e: Event & { currentTarget: HTMLInputElement }) {
		const [file] = takeFiles(e.currentTarget);
		if (!file) return;
		await run('thumb', async (s) => {
			const pic = await thumbFromFile(file);
			await replace(s, 'thumb', pic.blob, pic.name, pic.blob.type);
		});
	}

	// Delete one of the files the scan can do without.
	function removeFile({ part, label, gone }: (typeof FILES)[number]) {
		const file = scan.files[part];
		if (!file) return;
		if (!confirm(`Delete "${label}" (${fmtSize(file.size)}) from "${scan.name}"? ${gone}`)) return;
		return run(`remove-${part}`, async (s) => {
			const fields = part === 'mesh' ? { mesh: null, walls: null } : {};
			changed(await cloud.change(s, fields, { [part]: null }));
			if (part === 'mesh' && !left) {
				view.clearMesh();
				view.setShow('points');
			}
		});
	}
</script>

{#snippet uploading(progress: number, message: string)}
	<Progress {progress} {message} />
	<div class="buttons"><button onclick={() => uploadTask?.cancel()}>Cancel</button></div>
{/snippet}

{#if tab === 'edit'}
	{#if names.length > 1}
		<section>
			<h2>Merged from</h2>
			<p class="hint gap">The scans' names, as the legend shows them.</p>
			{#each names as _, i (i)}
				<input
					type="text"
					class="label"
					maxlength="120"
					aria-label="Name of scan {i + 1}"
					bind:value={names[i]}
					onchange={() => {
						if (!names[i].trim()) names[i] = scan.labels[i]; // it must have one
					}}
				/>
			{/each}
			<div class="buttons">
				<button class="primary" disabled={!dirty || busy !== null} onclick={save}>
					{busy === 'details' ? 'Saving…' : 'Save changes'}
				</button>
				<button disabled={!dirty || busy !== null} onclick={reset}>Undo changes</button>
				{#if saved && !dirty}<span class="ok">Saved</span>{/if}
			</div>
		</section>
	{/if}

	<section>
		<h2>Picture</h2>
		{#if upload?.part === 'thumb'}
			{@render uploading(upload.progress, 'Uploading the picture…')}
		{:else}
			<div class="buttons">
				<button
					disabled={busy !== null || !view.header}
					title="The 3D view as it is now, cropped to the list's shape"
					onclick={pictureFromView}
				>
					{busy === 'thumb' ? 'Saving…' : 'Use this view'}
				</button>
				<label class="button pick" class:disabled={busy !== null}>
					Upload a picture…
					<input type="file" accept="image/*" disabled={busy !== null} onchange={pictureFromFile} />
				</label>
			</div>
		{/if}
	</section>

	<section>
		<h2>Files</h2>
		<ul class="files">
			{#each FILES as f (f.part)}
				{@const file = scan.files[f.part]}
				{#if file}
					<li>
						<a href={file.url} target="_blank" rel="noopener">{f.label}</a>
						<span>{fmtSize(file.size)}</span>
						{#if f.gone}
							<button
								class="del"
								disabled={busy !== null}
								aria-label="Delete {f.label}"
								title={f.gone}
								onclick={() => removeFile(f)}
							>
								{busy === `remove-${f.part}` ? 'Deleting…' : 'Delete'}
							</button>
						{/if}
					</li>
				{/if}
			{/each}
		</ul>
		{#if upload?.part === 'raw'}
			{@render uploading(upload.progress, 'Uploading the full copy…')}
		{:else}
			<div class="buttons">
				<label class="button pick" class:disabled={busy !== null}>
					{scan.files.raw ? 'Replace the full copy…' : 'Add the full copy…'}
					<input
						type="file"
						accept={Object.keys(RAW_TYPES).join()}
						disabled={busy !== null}
						onchange={replaceRaw}
					/>
				</label>
			</div>
		{/if}
		{#if error?.tab === 'edit'}<Alert title={error.title} text={error.text} small scroll />{/if}
	</section>
{:else if tab === 'publish'}
	<section>
		<h2>Who sees it</h2>
		<Segmented
			label="Who sees it"
			options={[
				{ value: 'public', label: 'Public', title: 'Listed for everyone', disabled: busy !== null },
				{ value: 'hidden', label: 'Hidden', title: 'Only you see it', disabled: busy !== null }
			]}
			value={scan.public ? 'public' : 'hidden'}
			onselect={(v) => setPublic(v === 'public')}
		/>
		{#if EDITOR && SITE && scan.public}
			<p class="hint">
				<a href="{SITE}/scans/{cloud.slugOf(scan)}" target="_blank" rel="noopener">
					Its page on the website ↗
				</a>
			</p>
		{/if}
		{#if source}
			<p class="sub">Published from {source.name}, on this computer</p>
			<div class="buttons">
				<a class="button" href="/local/{source.id}">Open it</a>
				<a class="button" href="/publish/{source.id}">Publish again…</a>
			</div>
		{/if}
		{#if error?.tab === 'publish'}<Alert title={error.title} text={error.text} small scroll />{/if}
	</section>

	<section>
		<h2>Delete</h2>
		<p class="hint gap">
			Takes it and its files out of the online library. Copies on computers aren't touched.
		</p>
		<button class="danger" disabled={busy !== null} onclick={remove}>
			{busy === 'delete' ? 'Deleting…' : 'Delete from the online library'}
		</button>
	</section>
{/if}

<style lang="scss">
	@use 'variables' as *;
	@use 'mixins' as *;

	.ok {
		color: $ok;
		align-self: center;
		font-size: 13px;
	}

	ul.files {
		@include file-list(0 0 8px);

		li {
			align-items: center;
			min-height: 28px;
		}

		a {
			flex: 1;
		}

		.del {
			padding: 2px 8px;
			font-size: 12.5px;
		}
	}
</style>
