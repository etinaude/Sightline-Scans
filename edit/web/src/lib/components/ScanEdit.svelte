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
	import { fbMessage, fileStore, firebase } from '#lib/firebase.ts';
	import { toThumb } from '#lib/images.ts';
	import { library } from '#lib/library.svelte.ts';
	import { EDITOR, SITE } from '#lib/mode.ts';
	import { refreshShare } from '#lib/share.ts';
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
	const THUMB = { width: 640, height: 400 }; // the largest picture kept (the cards are 16:10)

	let form = $state({ labels: [] as string[] });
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

	// The scans on this computer, to find the one it was published from (the editor's only).
	$effect(() => {
		if (EDITOR && tab === 'publish' && !library.loaded) library.refresh();
	});

	// Filled once: another scan is another ScanEdit (the page drops this one first).
	reset();
	function reset() {
		form = { labels: [...scan.labels] };
		error = null;
	}

	let edits = $derived({ labels: form.labels.map((l, i) => l.trim() || scan.labels[i]) });
	let dirty = $derived(edits.labels.join('\n') !== scan.labels.join('\n'));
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
			const names = edits;
			await cloud.update(s.id, names);
			changed({ ...s, ...names });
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

	// The link picture is made from the scan's picture, unless it has a cover photo instead.
	const withShare = (part: string, next: CloudScanT) =>
		part === 'thumb' && !next.files.cover ? refreshShare(next) : next;

	// Put a new file in place of one of the scan's (or where it had none). It goes in an upload
	// folder of its own, so links to the old one never give the new; the document is changed
	// once it's up, and then the old file deleted.
	async function replace(
		s: CloudScanT,
		part: 'raw' | 'thumb',
		blob: Blob,
		name: string,
		contentType: string
	) {
		const { storage, st } = await fileStore();
		const { db, fs } = await firebase();
		const path = `${uploadFolder(s.id)}/${name}`;
		let file: CloudFileT;
		try {
			file = await sendFile(
				path,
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
		await fs.updateDoc(fs.doc(db, 'scans', s.id), {
			[`files.${part}`]: file,
			updatedAt: fs.serverTimestamp()
		});
		const old = s.files[part]?.path;
		changed(await withShare(part, { ...s, files: { ...s.files, [part]: file } }));
		if (old && old !== path) await st.deleteObject(st.ref(storage, old)).catch(() => {});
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

	// The picture at most THUMB's size, cropped to the cards' 16:10 when `crop`.
	async function picture(img: CanvasImageSource, w: number, h: number, crop: boolean) {
		let [sx, sy, sw, sh] = [0, 0, w, h];
		if (crop) {
			const want = THUMB.width / THUMB.height;
			if (w / h > want) [sx, sw] = [(w - h * want) / 2, h * want];
			else [sy, sh] = [(h - w / want) / 2, w / want];
		}
		const k = Math.min(1, THUMB.width / sw, THUMB.height / sh);
		const canvas = document.createElement('canvas');
		canvas.width = Math.round(sw * k);
		canvas.height = Math.round(sh * k);
		canvas.getContext('2d')!.drawImage(img, sx, sy, sw, sh, 0, 0, canvas.width, canvas.height);
		return toThumb(canvas);
	}

	// The picture from the 3D view as it is now (where the panel isn't).
	const pictureFromView = () =>
		run('thumb', async (s) => {
			if (!view.viewer) throw new Error('The scan isn’t showing yet.');
			const canvas = view.viewer.capture();
			const pic = await picture(canvas, canvas.width, canvas.height, true);
			await replace(s, 'thumb', pic.blob, pic.name, pic.blob.type);
		});

	async function pictureFromFile(e: Event & { currentTarget: HTMLInputElement }) {
		const [file] = takeFiles(e.currentTarget);
		if (!file) return;
		await run('thumb', async (s) => {
			let img: ImageBitmap;
			try {
				img = await createImageBitmap(file);
			} catch {
				throw new Error(`${file.name} isn't a picture this browser can read.`);
			}
			let pic: Awaited<ReturnType<typeof picture>>;
			try {
				pic = await picture(img, img.width, img.height, false);
			} finally {
				img.close();
			}
			await replace(s, 'thumb', pic.blob, pic.name, pic.blob.type);
		});
	}

	// Delete one of the files the scan can do without. The document first, so nobody is given a
	// link to a file that's going.
	function removeFile(part: PartT) {
		const f = FILES.find((f) => f.part === part)!;
		const file = scan.files[part];
		if (
			!file ||
			!confirm(`Delete "${f.label}" (${fmtSize(file.size)}) from "${scan.name}"? ${f.gone}`)
		)
			return;
		return run(`remove-${part}`, async (s) => {
			const { db, fs } = await firebase();
			const changes: Partial<CloudScanT> = part === 'mesh' ? { mesh: null, walls: null } : {};
			await fs.updateDoc(fs.doc(db, 'scans', s.id), {
				[`files.${part}`]: null,
				...changes,
				updatedAt: fs.serverTimestamp()
			});
			changed(await withShare(part, { ...s, ...changes, files: { ...s.files, [part]: null } }));
			if (part === 'mesh' && !left) {
				view.clearMesh();
				view.setShow('points');
			}
			const { storage, st } = await fileStore();
			await st.deleteObject(st.ref(storage, file.path)).catch(() => {});
		});
	}
</script>

{#snippet uploading(progress: number, message: string)}
	<Progress {progress} {message} />
	<div class="buttons"><button onclick={() => uploadTask?.cancel()}>Cancel</button></div>
{/snippet}

{#if tab === 'edit'}
	{#if form.labels.length > 1}
		<section>
			<h2>Merged from</h2>
			<p class="hint gap">The scans' names, as the legend shows them.</p>
			{#each form.labels as _, i (i)}
				<input
					type="text"
					class="label"
					maxlength="120"
					aria-label="Name of scan {i + 1}"
					bind:value={form.labels[i]}
					onchange={() => {
						if (!form.labels[i].trim()) form.labels[i] = scan.labels[i]; // it must have one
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
						<span class="size">{fmtSize(file.size)}</span>
						{#if f.gone}
							<button
								class="del"
								disabled={busy !== null}
								aria-label="Delete {f.label}"
								title={f.gone}
								onclick={() => removeFile(f.part)}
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
						accept=".laz,.las,.pcd,.ply"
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

	.ok {
		color: $ok;
		align-self: center;
		font-size: 13px;
	}

	ul.files {
		list-style: none;
		padding: 0;
		margin: 0 0 8px;

		li {
			display: flex;
			align-items: center;
			gap: 8px;
			padding: 2px 0;
			font-size: 13px;
			min-height: 28px;
		}

		a {
			flex: 1;
		}

		.size {
			color: $muted;
		}

		.del {
			padding: 2px 8px;
			font-size: 12.5px;
		}
	}
</style>
