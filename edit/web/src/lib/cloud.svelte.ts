// The online library: the published scans (Firestore documents scans/{id}, files in Storage).
// Everyone sees the public ones; the owner sees all of them and can change or delete them. Kept
// here rather than in a page, so coming back to the list doesn't wait for it again.
import { account } from '#lib/account.svelte.ts';
import { cardPicture } from '#lib/files.ts';
import { configured, fbCode, fbMessage, fileStore, firebase } from '#lib/firebase.ts';
import { tagWords } from '#lib/info.ts';
import { matcher, sorter, type LookT, type ScanTextT, type SortT } from '#lib/scanlist.ts';
import { refreshShare } from '#lib/share.ts';
import { assignSlugs, chooseSlug, type SluggableT } from '#lib/slug.ts';
import { counted, gunzip } from '#lib/streams.ts';
import type { CloudFileT, CloudScanT } from '#lib/types/types.ts';

// The fields the owner edits on a published scan.
export type EditT = Partial<Pick<CloudScanT, 'name' | 'cave' | 'notes' | 'labels' | 'public'>>;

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
		if (!this.loaded || !this.asOwner || this.error) await this.refresh();
		if (this.error) throw new Error(this.error);
		return chooseSlug(id, name, this.scans.map(sluggable));
	}

	// For a page that shows the list, as it starts: read once sign-in is known, and again when the
	// owner signs in or out.
	keepListed() {
		$effect(() => {
			if (configured && account.ready && (!this.loaded || this.asOwner !== account.owner))
				void this.refresh();
		});
	}

	async refresh() {
		try {
			const { db, fs } = await firebase();
			const owner = account.owner;
			const all = fs.collection(db, 'scans');
			// Rules aren't filters: visitors must ask only for public scans, or be refused.
			const q = owner ? all : fs.query(all, fs.where('public', '==', true));
			const snap = await fs.getDocs(q);
			this.scans = snap.docs.map((d) => fromDoc(d.id, d.data()));
			this.asOwner = owner;
			this.error = null;
			if (owner) {
				void this.#addCards();
				void this.#backfill();
			}
		} catch (err) {
			this.error = fbMessage(err);
		} finally {
			this.loaded = true;
		}
	}

	// Give each scan whose card picture is missing or out of date (published before cards, or its
	// picture changed since) a new one, one at a time, behind the list. Not counted as a change
	// (updatedAt); one that fails is tried again next time. Each scan as the list has it now: a
	// refresh meanwhile starts another run, and the two must not both make one.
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
				this.scans = this.scans.map((o) =>
					o.id === id ? { ...o, files: { ...o.files, card: made } } : o
				);
			} catch {
				// Offline, or the list changed under it: the card shows the file meanwhile.
			} finally {
				this.#carding.delete(id);
			}
		}
	}

	// Scans published before slugs and link pictures get them, once a session each: the slug as
	// worked out now, stored so it stays put however the others change (only the slug changes, not
	// updatedAt), and share.jpg (#lib/share.ts). One the rules refuse (older than them, or deployed
	// before slugs) keeps a worked-out slug and shows its picture.
	async #backfill() {
		const { db, fs } = await firebase();
		const put = (id: string, change: (s: CloudScanT) => Partial<CloudScanT>) =>
			(this.scans = this.scans.map((o) => (o.id === id ? { ...o, ...change(o) } : o)));
		for (const s of this.scans) {
			if (this.#backfilled.has(s.id)) continue;
			this.#backfilled.add(s.id);
			if (!s.slug) {
				const slug = this.slugOf(s);
				fs.updateDoc(fs.doc(db, 'scans', s.id), { slug }).then(
					() => put(s.id, () => ({ slug })),
					() => {}
				);
			}
			if (!s.files.share)
				refreshShare(s).then(
					({ files: { share } }) => share && put(s.id, (o) => ({ files: { ...o.files, share } }))
				);
		}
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
		if (known) return (await this.get(known.id)) ?? null;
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
		if (!this.loaded || this.asOwner !== account.owner) await this.refresh();
		return this.scans.find((s) => this.slugOf(s) === key || s.id === key) ?? byId;
	}

	// Searched, filtered and sorted as the Scans page asks.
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

	async update(id: string, edit: EditT) {
		const { db, fs } = await firebase();
		await fs.updateDoc(fs.doc(db, 'scans', id), { ...edit, updatedAt: fs.serverTimestamp() });
		this.scans = this.scans.map((s) => (s.id === id ? { ...s, ...edit } : s));
	}

	// The document first, so nobody is shown a scan whose files are going; then every file under
	// scans/{id}/ (from every upload, should an earlier one have been left behind).
	async remove(id: string) {
		const { db, fs } = await firebase();
		await fs.deleteDoc(fs.doc(db, 'scans', id));
		this.scans = this.scans.filter((s) => s.id !== id);
		await removeFiles(`scans/${id}`);
	}
}

// Delete every file under a Storage folder, however deep.
export async function removeFiles(folder: string) {
	const { storage, st } = await fileStore();
	const walk = async (ref: ReturnType<typeof st.ref>) => {
		const list = await st.listAll(ref);
		await Promise.all(list.items.map((item) => st.deleteObject(item)));
		for (const sub of list.prefixes) await walk(sub);
	};
	await walk(st.ref(storage, folder));
}

// Delete every file of a scan its document no longer points at (`keep`: their paths): those
// replaced, and any upload left half done.
export async function removeUnused(scanId: string, keep: Set<string>) {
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
// saying how many bytes have come so far.
export async function fetchFile(
	url: string,
	gzipped: boolean,
	onProgress?: (bytes: number) => void
): Promise<ArrayBuffer> {
	let res: Response;
	try {
		res = await fetch(url);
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
