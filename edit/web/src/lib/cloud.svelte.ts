// The online library: the published scans (Firestore documents scans/{id}, files in Storage).
// Everyone sees the public ones; the owner sees all of them and can change or delete them. Kept
// here rather than in a page, so coming back to the list doesn't wait for it again.
import { untrack } from 'svelte';
import { account } from '#lib/account.svelte.ts';
import { cardPicture } from '#lib/files.ts';
import { configured, fbCode, fbMessage, fileStore, firebase } from '#lib/firebase.ts';
import { matcher, sorter, type LookT, type ScanTextT, type SortT } from '#lib/scanlist.ts';
import { refreshShare } from '#lib/share.ts';
import { assignSlugs, chooseSlug, type SluggableT } from '#lib/slug.ts';
import { counted, gunzip } from '#lib/streams.ts';
import { tagWords } from '#lib/tags.ts';
import type { CloudFileT, CloudScanT } from '#lib/types/types.ts';

// The fields the owner edits on a published scan as they are. A new name goes through
// updateOnline (info.svelte.ts), which gives it its slug and link picture too.
export type EditT = Partial<Pick<CloudScanT, 'labels' | 'public'>>;

type TimestampLikeT = { toDate(): Date } | null | undefined;

// A document as the page uses it: its id, and timestamps as Dates.
function fromDoc(id: string, data: Record<string, unknown>): CloudScanT {
	const date = (t: unknown) => (t as TimestampLikeT)?.toDate?.() ?? null;
	return {
		...(data as Omit<CloudScanT, 'id' | 'createdAt' | 'updatedAt'>),
		id,
		createdAt: date(data.createdAt),
		updatedAt: date(data.updatedAt)
	};
}

const sluggable = (s: CloudScanT): SluggableT => ({
	id: s.id,
	name: s.name,
	slug: s.slug,
	public: s.public,
	createdAt: s.createdAt?.getTime() ?? 0
});

// What the Scans page searches and filters a published scan by.
export const cloudText = (s: CloudScanT): ScanTextT => ({
	texts: [s.name, s.cave, s.notes, s.info?.description, ...s.labels, ...tagWords(s.info?.tags)],
	tags: s.info?.tags ?? []
});

class Cloud {
	scans = $state.raw<CloudScanT[]>([]);
	loaded = $state(false);
	error = $state<string | null>(null);
	asOwner = false; // whether the list was read as the owner (with the hidden scans)
	publishing: string | null = null; // the scan a publish is sending files for (publish.svelte.ts)
	#reads = 0; // reads of the list begun,
	#shown = 0; // and which of them the list is from
	#slugs = $derived(assignSlugs(this.scans.map(sluggable)));
	#backfilled = new Set<string>(); // the scans #backfill() has seen to
	#carding = new Set<string>(); // the scans #addCards() is making a card for

	// Its address on the website: /scans/<this>. The doc's id for a scan published before slugs
	// that isn't in the list (still loading), which the page still opens.
	slugOf(s: CloudScanT): string {
		return this.#slugs.get(s.id) ?? s.slug ?? s.id;
	}

	// The slug to store for a scan the owner publishes (id null: a new one) or updates under this
	// name, unique among all the scans, hidden ones too.
	async newSlug(id: string | null, name: string): Promise<string> {
		if (!this.#listed) await this.refresh();
		if (this.error) throw new Error(this.error);
		return chooseSlug(id, name, this.scans.map(sluggable));
	}

	// Whether the list was read, and as this person: a visitor's lacks the hidden scans.
	get #listed() {
		return this.loaded && !this.error && this.asOwner === account.owner;
	}

	// For a page that shows the list, as it starts: read once sign-in is known, again when the owner
	// signs in or out, and again if it couldn't be read before.
	keepListed() {
		$effect(() => {
			if (!configured || !account.ready) return;
			// Not followed: a read that fails again mustn't start another.
			const failed = untrack(() => this.error !== null);
			if (!this.loaded || this.asOwner !== account.owner || failed) void this.refresh();
		});
	}

	// Read the list again; `error` says if that failed.
	async refresh() {
		const read = ++this.#reads;
		const superseded = () => read < this.#shown; // a later read has answered already
		try {
			const { db, fs } = await firebase();
			const owner = account.owner;
			const all = fs.collection(db, 'scans');
			// Rules aren't filters: visitors must ask only for public scans, or be refused.
			const q = owner ? all : fs.query(all, fs.where('public', '==', true));
			const snap = await fs.getDocs(q);
			if (superseded()) return;
			this.#shown = read;
			this.scans = snap.docs.map((d) => fromDoc(d.id, d.data()));
			this.asOwner = owner;
			this.error = null;
			if (owner) {
				void this.#addCards();
				void this.#backfill();
			}
		} catch (err) {
			if (!superseded()) this.error = fbMessage(err);
		} finally {
			this.loaded = true;
		}
	}

	// A card picture for each scan whose card is missing or out of date, one at a time, behind the
	// list; not counted as a change (updatedAt), and one that fails is tried again next time. Each
	// scan as the list has it now: a refresh meanwhile starts another run, which mustn't make it too.
	async #addCards() {
		const { db, fs } = await firebase();
		for (const { id } of this.scans) {
			const s = this.scans.find((o) => o.id === id);
			if (!s || this.#carding.has(id)) continue;
			const { source, card } = cardOf(s);
			if (!source || card) continue;
			this.#carding.add(id);
			try {
				const made = await cardFile(source, Boolean(s.files.cover));
				await fs.updateDoc(fs.doc(db, 'scans', id), { 'files.card': made });
				this.#patch(id, (o) => ({ files: { ...o.files, card: made } }));
			} catch {
				// Offline, or the list changed under it: the card shows the file meanwhile.
			} finally {
				this.#carding.delete(id);
			}
		}
	}

	// Once a session, for scans published before them: store the worked-out slug (only `slug`
	// changes, not updatedAt) and make share.jpg, one at a time, as each takes a canvas and an
	// upload.
	async #backfill() {
		const { db, fs } = await firebase();
		for (const s of this.scans) {
			if (this.#backfilled.has(s.id)) continue;
			this.#backfilled.add(s.id);
			if (!s.slug) {
				const slug = this.slugOf(s);
				try {
					await fs.updateDoc(fs.doc(db, 'scans', s.id), { slug });
					this.#patch(s.id, () => ({ slug }));
				} catch {
					// The rules refuse it, say: the worked-out slug still does.
				}
			}
			if (!s.files.share) {
				const { share } = (await refreshShare(s)).files;
				if (share) this.#patch(s.id, (o) => ({ files: { ...o.files, share } }));
			}
		}
	}

	#patch(id: string, change: (s: CloudScanT) => Partial<CloudScanT>) {
		this.scans = this.scans.map((s) => (s.id === id ? { ...s, ...change(s) } : s));
	}

	// A scan as its document now is, in place of the one listed: what's published next starts from
	// the list.
	put(scan: CloudScanT) {
		this.scans = this.scans.map((s) => (s.id === scan.id ? scan : s));
	}

	async get(id: string): Promise<CloudScanT | null> {
		const { db, fs } = await firebase();
		const snap = await fs.getDoc(fs.doc(db, 'scans', id));
		return snap.exists() ? fromDoc(snap.id, snap.data()) : null;
	}

	// The scan at /scans/<key>: by its slug, or by the doc's id (the older addresses). One with no
	// stored slug is found in the whole list, which also tells its worked-out slug.
	async find(key: string): Promise<CloudScanT | null> {
		const known = this.scans.find((s) => this.slugOf(s) === key || s.id === key);
		if (known) return this.get(known.id);
		const { db, fs } = await firebase();
		// Rules aren't filters: visitors must ask only for public scans, or be refused.
		const filters = [fs.where('slug', '==', key), fs.limit(1)];
		if (!account.owner) filters.unshift(fs.where('public', '==', true));
		const snap = await fs.getDocs(fs.query(fs.collection(db, 'scans'), ...filters));
		if (!snap.empty) return fromDoc(snap.docs[0].id, snap.docs[0].data());
		// A doc that isn't there is refused to visitors (the rules can't see it's public).
		const byId = await this.get(key).catch((err) => {
			if (fbCode(err) === 'permission-denied') return null;
			throw err;
		});
		if (byId?.slug) return byId;
		if (!this.#listed) await this.refresh();
		return this.scans.find((s) => this.slugOf(s) === key || s.id === key) ?? byId;
	}

	shown(look: LookT, sort: SortT): CloudScanT[] {
		const matches = matcher(look);
		return this.scans
			.filter((s) => matches(cloudText(s)))
			.sort(
				sorter(sort, {
					time: (s) => (s.savedAt ? Date.parse(s.savedAt) : s.createdAt?.getTime()) || 0,
					points: (s) => s.points
				})
			);
	}

	// The scan published from a local one (matched by its folder in the library), if any.
	fromSource(folder: string): CloudScanT | undefined {
		return this.scans.find((s) => s.source?.folder === folder);
	}

	// Before any other change to a scan: a publish ends by writing its whole document from what was
	// online when it began, so it would undo the change, and point at files the change deleted.
	checkNotPublishing(id: string) {
		if (this.publishing === id)
			throw new Error('It’s being published: wait until that ends, or cancel it.');
	}

	async update(id: string, edit: EditT) {
		this.checkNotPublishing(id);
		const { db, fs } = await firebase();
		await fs.updateDoc(fs.doc(db, 'scans', id), { ...edit, updatedAt: fs.serverTimestamp() });
		this.#patch(id, () => edit);
	}

	// The document first, so nobody is shown a scan whose files are going; then every file under
	// scans/{id}/ (from every upload, should an earlier one have been left behind).
	async remove(id: string) {
		this.checkNotPublishing(id);
		const { db, fs } = await firebase();
		await fs.deleteDoc(fs.doc(db, 'scans', id));
		this.scans = this.scans.filter((s) => s.id !== id);
		await removeUnused(id);
	}
}

// Delete every file of a scan, however deep, but those its document points at (`keep`: their
// paths): those replaced, and any upload left half done.
export async function removeUnused(scanId: string, keep: ReadonlySet<string> = new Set()) {
	const { storage, st } = await fileStore();
	const walk = async (ref: ReturnType<typeof st.ref>) => {
		const list = await st.listAll(ref);
		await Promise.all(
			list.items.filter((item) => !keep.has(item.fullPath)).map((item) => st.deleteObject(item))
		);
		for (const sub of list.prefixes) await walk(sub);
	};
	await walk(st.ref(storage, `scans/${scanId}`));
}

export const cloud = new Cloud();

// Fetch a file by its link, gunzipping a .gz one (the view's points and walls are stored gzipped),
// saying how many bytes have come so far. Fails once `signal` aborts it.
export async function fetchFile(
	url: string,
	gzipped: boolean,
	{ onProgress, signal }: { onProgress?: (bytes: number) => void; signal?: AbortSignal } = {}
): Promise<ArrayBuffer> {
	let res: Response;
	try {
		res = await fetch(url, { signal });
	} catch {
		throw new Error("Can't download the scan's files: are you online?");
	}
	if (!res.ok) throw new Error(`Couldn't download the scan's files (${res.status})`);
	if (!res.body) return res.arrayBuffer();
	let body: ReadableStream<Uint8Array> = res.body;
	if (onProgress) {
		let bytes = 0;
		body = counted(body, (n) => onProgress((bytes += n)));
	}
	if (gzipped) body = gunzip(body);
	return new Response(body).arrayBuffer();
}

// A scan's card picture: the file it shows (the cover, else the picture from above), and its small
// copy kept in the document when that was made from this very file (else null: a scan published
// before cards, or whose picture changed since).
export function cardOf(s: CloudScanT): { source: CloudFileT | null; card: CloudFileT | null } {
	const source = s.files.cover ?? s.files.thumb ?? null;
	const card = source && s.files.card?.path === source.path ? s.files.card : null;
	return { source, card };
}

// The card picture to keep in a scan's document, made from its file in Storage.
export async function cardFile(source: CloudFileT, photo: boolean): Promise<CloudFileT> {
	const blob = await cardPicture(
		new Blob([await fetchFile(source.url, false)], { type: source.contentType }),
		photo
	);
	const url = await new Promise<string>((resolve, reject) => {
		const reader = new FileReader();
		reader.onload = () => resolve(reader.result as string);
		reader.onerror = () => reject(reader.error);
		reader.readAsDataURL(blob);
	});
	return { name: 'card', size: blob.size, contentType: blob.type, path: source.path, url };
}
