<script lang="ts">
	// A scan on this computer's Info tab: a form for the owner, read-only otherwise. Changes save
	// themselves a moment after they're made (drafts.changed); putting them online for a published
	// scan is the panel's footer's (PublishBar).
	import { onDestroy, tick, untrack } from 'svelte';
	import { message, tokenUrl } from '#lib/api.ts';
	import EntranceMap from '#lib/components/EntranceMap.svelte';
	import InfoView from '#lib/components/InfoView.svelte';
	import PhotoDrop from '#lib/components/PhotoDrop.svelte';
	import Segmented from '#lib/components/Segmented.svelte';
	import Tag from '#lib/components/Tag.svelte';
	import { takeFiles } from '#lib/files.ts';
	import { fmtSize } from '#lib/format.ts';
	import {
		FILE_MAX,
		fileName,
		freeName,
		hasLocalInfo,
		MAX_FILES,
		roughly,
		type ShareT
	} from '#lib/info.ts';
	import { drafts, makePhoto } from '#lib/info.svelte.ts';
	import { offeredTags, TAG_GROUPS, toggleTag } from '#lib/tags.ts';
	import type { InfoAnswerT, ScanDetailT } from '#lib/types/types.ts';

	let {
		detail,
		editable,
		onchange
	}: {
		detail: ScanDetailT;
		editable: boolean;
		onchange: (state: InfoAnswerT) => void; // what's saved now
	} = $props();

	const SHARES: { value: ShareT; label: string; title: string }[] = [
		{ value: 'exact', label: 'Exact spot', title: 'Visitors see exactly where it is' },
		{ value: 'approximate', label: 'Rough area', title: 'Visitors see a circle about 2 km across' },
		{ value: 'none', label: 'Nothing', title: 'Visitors don’t see where it is' }
	];

	let shrinking = $state(false); // the photo chosen is being made smaller
	let error = $state<string | null>(null);
	let overFiles = $state(false); // files dragged over the list
	let entranceMap = $state<ReturnType<typeof EntranceMap>>();

	// Another scan is another LocalInfo (the page drops this one first), but what was begun here can
	// end after it.
	const id = untrack(() => detail.id);
	let d = $derived(drafts.all[id]);
	let saved = $derived(drafts.saves[id]);
	let status = $derived.by(() => {
		if (saved?.busy || saved?.failed) return saved.text;
		if (drafts.dirty(id)) return 'Saving…'; // in a moment
		return saved ? 'Saved' : 'Changes save by themselves';
	});
	let disabled = $derived(!detail.info_writable);
	let savedPhoto = $derived(
		detail.info_photo ? tokenUrl(`library/${id}/info/photo?v=${detail.info_photo.modified}`) : null
	);
	let photo = $derived(d?.photo === undefined ? savedPhoto : (d.photo?.url ?? null));
	let savedFiles = $derived(
		detail.info_files.map((f) => ({ name: f.name, size: f.size, href: fileUrl(f.name) }))
	);

	// The draft begins from what's saved (or carries on from before: another tab, say).
	$effect.pre(() => {
		if (editable && !drafts.all[id]) drafts.get(id, detail);
	});

	// Leaving the tab saves what's waiting to be.
	onDestroy(() => {
		if (editable) drafts.flush(id);
	});

	const fileUrl = (name: string) =>
		tokenUrl(`library/${id}/info/files/${encodeURIComponent(name)}`);

	// What a save that ends once another scan is open says isn't that one's.
	const changed = () => drafts.changed(id, (state) => detail?.id === id && onchange(state));

	function toggle(tag: string) {
		if (!d) return;
		d.tags = toggleTag(d.tags, tag);
		changed();
	}

	function place(lat: number, lon: number) {
		if (!d || disabled) return;
		d.entrance = { lat: round(lat), lon: round(lon), alt: d.entrance?.alt ?? null };
		changed();
	}

	const round = (v: number) => Math.round(v * 1e6) / 1e6; // 0.1 m, finer than a click

	function setAlt(value: string) {
		if (!d?.entrance) return;
		const v = value.trim() === '' ? null : Number(value);
		d.entrance = { ...d.entrance, alt: v === null || !Number.isFinite(v) ? null : v };
		changed();
	}

	function clearEntrance() {
		if (!d) return;
		d.entrance = null;
		changed();
	}

	async function choosePhoto(file: File | undefined) {
		if (!file || !d || disabled) return;
		shrinking = true;
		error = null;
		try {
			const p = await makePhoto(file);
			const draft = drafts.all[id]; // not d: a save meanwhile began another
			if (draft.photo) URL.revokeObjectURL(draft.photo.url);
			draft.photo = p;
			changed();
		} catch (err) {
			error = `Can’t use that photo: ${message(err)}`;
		} finally {
			shrinking = false;
		}
	}

	function removePhoto() {
		if (!d) return;
		if (d.photo) URL.revokeObjectURL(d.photo.url);
		d.photo = savedPhoto ? null : undefined;
		changed();
	}

	// Each file goes in under a name every system can save, and not one the list has already.
	function addFiles(list: File[]) {
		if (!d || disabled || !list.length) return;
		const big: string[] = [];
		let full = false;
		for (const file of list) {
			if (file.size > FILE_MAX) {
				big.push(file.name);
				continue;
			}
			if (d.files.length >= MAX_FILES) {
				full = true;
				break;
			}
			const name = freeName(
				fileName(file.name),
				d.files.map((f) => f.name)
			);
			d.files = [...d.files, { name, size: file.size, file }];
		}
		error =
			big.length || full
				? [
						big.length &&
							`Not added: ${big.join(', ')}, larger than ${FILE_MAX / 2 ** 20} MB, the most a file can be.`,
						full && `Not added: the Info takes ${MAX_FILES} files at most.`
					]
						.filter(Boolean)
						.join(' ')
				: null;
		changed();
	}

	function removeFile(name: string) {
		if (!d) return;
		d.files = d.files.filter((f) => f.name !== name);
		changed();
	}
</script>

{#if !editable}
	{#if hasLocalInfo(detail)}
		<InfoView
			info={detail.info}
			photo={savedPhoto}
			notes={detail.notes}
			files={savedFiles}
			noEntrance="Not set."
		/>
	{/if}
{:else if detail.info_problem}
	<section>
		<p class="hint">{detail.info_problem}</p>
	</section>
{:else if d}
	{#if disabled}
		<section>
			<p class="note warn">This scan’s folder is read-only, so its info can’t be saved.</p>
		</section>
	{/if}

	<p class="status" class:failed={saved?.failed} role="status">{status}</p>
	{#if error}<p class="error" role="alert">{error}</p>{/if}

	<section>
		<label class="field">
			Place
			<input
				type="text"
				maxlength="200"
				placeholder={detail.saved_name}
				{disabled}
				bind:value={d.cave}
				oninput={changed}
			/>
		</label>
		<label class="field">
			Description
			<textarea
				rows="6"
				maxlength="5000"
				placeholder="What it is, how to find it, what's inside…"
				{disabled}
				bind:value={d.description}
				oninput={changed}></textarea>
		</label>
	</section>

	<section>
		<h2>Tags</h2>
		{#each TAG_GROUPS as g (g.id)}
			{@const tags = offeredTags(d.tags).filter((t) => t.group === g.id)}
			{#if tags.length}
				<h3>{g.label}</h3>
				<div class="tags" role="group" aria-label={g.label}>
					{#each tags as t (t.id)}
						<Tag
							id={t.id}
							pressed={d.tags.includes(t.id)}
							{disabled}
							onclick={() => toggle(t.id)}
						/>
					{/each}
				</div>
			{/if}
		{/each}
	</section>

	<section>
		<h2>Location</h2>
		<EntranceMap
			bind:this={entranceMap}
			pin={d.entrance}
			area={d.entrance && d.share === 'approximate' ? roughly(d.entrance) : null}
			editable={!disabled}
			onpick={place}
			onclear={clearEntrance}
		/>
		<PhotoDrop
			{photo}
			label="Photo of the place, such as its entrance"
			alt="The place"
			busy={shrinking}
			{disabled}
			onchoose={choosePhoto}
			onremove={removePhoto}
		/>
		<h3>Visitors see</h3>
		<Segmented
			label="What visitors see of the location"
			options={SHARES.map((s) => ({ ...s, disabled: disabled || !d.entrance }))}
			value={d.share}
			onselect={(v) => {
				d.share = v;
				changed();
				if (v === 'approximate') tick().then(() => entranceMap?.fit()); // the circle visitors see
			}}
		/>
		{#if d.entrance}
			<label class="alt">
				Altitude
				<input
					type="number"
					step="1"
					placeholder="optional"
					{disabled}
					value={d.entrance.alt ?? ''}
					oninput={(e) => setAlt(e.currentTarget.value)}
				/>
				m
			</label>
		{/if}
	</section>

	<section
		class="files-drop"
		class:over={overFiles}
		aria-labelledby="info-files"
		ondragover={(e) => {
			if (!e.dataTransfer?.types.includes('Files')) return;
			// Taken even when disabled: else the browser opens the file, leaving the editor.
			e.preventDefault();
			if (disabled) e.dataTransfer.dropEffect = 'none';
			else overFiles = true;
		}}
		ondragleave={() => (overFiles = false)}
		ondrop={(e) => {
			e.preventDefault();
			e.stopPropagation();
			overFiles = false;
			addFiles([...(e.dataTransfer?.files ?? [])]);
		}}
	>
		<h2 id="info-files">Files</h2>
		{#if d.files.length}
			<ul class="files">
				{#each d.files as f (f.name)}
					<li>
						{#if f.file}
							<span class="name" title={f.name}>{f.name}</span>
							<span class="new">saving…</span>
						{:else}
							<a class="name" href={fileUrl(f.name)} download={f.name} title="Download {f.name}">
								{f.name}
							</a>
						{/if}
						<span class="size">{fmtSize(f.size)}</span>
						<button
							class="del"
							{disabled}
							aria-label="Remove {f.name}"
							title="Remove it"
							onclick={() => removeFile(f.name)}
						>
							×
						</button>
					</li>
				{/each}
			</ul>
		{/if}
		<div class="buttons">
			<label class="button pick" class:disabled>
				Add files…
				<input
					type="file"
					multiple
					{disabled}
					onchange={(e) => addFiles(takeFiles(e.currentTarget))}
				/>
			</label>
		</div>
	</section>
{/if}

<style lang="scss">
	@use 'variables' as *;
	@use 'mixins' as *;

	.alt {
		display: flex;
		align-items: center;
		gap: 8px;
		margin-top: 10px;
		font-size: 13px;
		color: $muted;

		input {
			width: 92px;
			padding: 6px 8px;
			color: $text;
		}
	}

	.tags {
		display: flex;
		flex-wrap: wrap;
		gap: 6px;
	}

	h2 + h3 {
		margin-top: 0;
	}

	.field {
		display: flex;
		flex-direction: column;
		gap: 4px;
		font-size: 13px;
		color: $muted;

		input,
		textarea {
			color: $text;
		}

		textarea {
			resize: vertical;
			line-height: 1.45;
		}

		& + .field {
			margin-top: 10px;
		}
	}

	.files-drop {
		transition: background 0.15s;

		&.over {
			background: $accent-t;
		}
	}

	ul.files {
		list-style: none;
		padding: 0;
		margin: 0;

		li {
			display: flex;
			align-items: center;
			gap: 8px;
			min-height: 28px;
			font-size: 13px;
		}

		.name {
			flex: 1;
			min-width: 0;
			overflow: hidden;
			text-overflow: ellipsis;
			white-space: nowrap;
		}

		.new {
			color: $warn;
			font-size: 12px;
			flex: none;
		}

		.size {
			color: $muted;
			flex: none;
		}

		.del {
			flex: none;
			padding: 0 8px;
			line-height: 22px;
		}
	}

	.status {
		margin: 0 0 12px;
		font-size: 12.5px;
		color: $muted;

		&.failed {
			color: $error;
		}
	}

	.error {
		@include footer-error;
		margin: 0 0 12px;
	}
</style>
