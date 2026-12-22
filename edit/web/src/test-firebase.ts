// The online library, in memory, for the tests: import this first and the app's Firebase calls
// (lib/firebase.ts) go to `online` instead. Only what the app calls, answering as Firebase does.
import { mock } from 'bun:test';
import * as real from './lib/firebase.ts';

type DocT = Record<string, unknown>;
type RefT = { fullPath: string };
type UserT = { uid: string; email: string; displayName: string; photoURL: null };
type QueryT = { filters: ((d: DocT) => boolean)[] };

export const online = {
	docs: new Map<string, DocT>(), // scans/{id}
	files: new Map<string, Blob>(), // by path
	log: [] as string[], // what was written, in order
	reading: async () => {}, // called as one document is read: may wait, or throw to refuse it
	listing: async () => {}, // called as the documents are listed: may wait
	// Called as each file starts to upload: may wait, or throw to fail it.
	uploading: async (_path: string) => {},
	deleting: async (_path: string) => {}, // as a file is deleted: may throw to fail it
	// Called once a document is written: may throw, as if the answer was lost.
	written: () => {},
	// Someone signed in, or out (null), as the app hears of it.
	signedIn: (_user: UserT | null) => {},
	reset() {
		this.docs.clear();
		this.files.clear();
		this.log = [];
		this.reading = async () => {};
		this.listing = async () => {};
		this.uploading = async () => {};
		this.deleting = async () => {};
		this.written = () => {};
	}
};

let made = 0; // new documents, for an id each

const timestamp = (d: Date) => ({ toDate: () => d });
const read = (id: string) => {
	const d = online.docs.get(id);
	return { id, exists: () => Boolean(d), data: () => ({ ...d }) };
};

const fs = {
	collection: (): QueryT => ({ filters: [] }),
	doc: (_from: unknown, _name?: string, id: string = `new${++made}`) => ({ id }),
	query: (q: QueryT, ...filters: QueryT['filters']): QueryT => ({
		filters: [...q.filters, ...filters]
	}),
	where: (key: string, _is: string, value: unknown) => (d: DocT) => d[key] === value,
	limit: () => () => true,
	serverTimestamp: () => timestamp(new Date()),
	async getDoc({ id }: { id: string }) {
		await online.reading();
		return read(id);
	},
	async getDocs({ filters }: QueryT) {
		const found = [...online.docs].filter(([, d]) => filters.every((f) => f(d)));
		await online.listing();
		return { empty: !found.length, docs: found.map(([id]) => read(id)) };
	},
	async setDoc({ id }: { id: string }, data: DocT) {
		const { createdAt } = data;
		online.docs.set(id, {
			...data,
			createdAt: createdAt instanceof Date ? timestamp(createdAt) : createdAt
		});
		online.log.push(`doc ${id}`);
		online.written();
	},
	async updateDoc({ id }: { id: string }, changes: DocT) {
		const d = online.docs.get(id);
		if (!d) throw Object.assign(new Error('No such document'), { code: 'not-found' });
		const next = { ...d, files: { ...(d.files as DocT) } };
		for (const [key, value] of Object.entries(changes)) {
			if (key.startsWith('files.')) (next.files as DocT)[key.slice(6)] = value;
			else (next as DocT)[key] = value;
		}
		online.docs.set(id, next);
	},
	deleteDoc: async ({ id }: { id: string }) => void online.docs.delete(id)
};

const st = {
	ref: (_storage: unknown, path: string): RefT => ({ fullPath: path }),
	uploadBytesResumable({ fullPath }: RefT, blob: Blob) {
		let cancelled = false;
		return {
			cancel: () => (cancelled = true),
			async on(
				_event: string,
				sent: (s: { bytesTransferred: number }) => void,
				failed: (err: unknown) => void,
				done: () => void
			) {
				try {
					await online.uploading(fullPath);
				} catch (err) {
					return failed(err);
				}
				if (cancelled) return failed(Object.assign(new Error(), { code: 'storage/canceled' }));
				online.files.set(fullPath, blob);
				online.log.push(fullPath);
				sent({ bytesTransferred: blob.size });
				done();
			}
		};
	},
	getDownloadURL: async ({ fullPath }: RefT) => `https://files.test/${fullPath}`,
	getMetadata: async () => ({}),
	updateMetadata: async () => {},
	async deleteObject({ fullPath }: RefT) {
		await online.deleting(fullPath);
		online.files.delete(fullPath);
	},
	async listAll({ fullPath }: RefT) {
		const under = [...online.files.keys()].filter((p) => p.startsWith(`${fullPath}/`));
		const rest = under.map((p) => p.slice(fullPath.length + 1).split('/'));
		const folders = new Set(rest.filter((r) => r.length > 1).map((r) => r[0]));
		return {
			items: rest.filter((r) => r.length === 1).map(([f]) => ({ fullPath: `${fullPath}/${f}` })),
			prefixes: [...folders].map((f) => ({ fullPath: `${fullPath}/${f}` }))
		};
	}
};

const authSdk = {
	getRedirectResult: async () => null,
	onAuthStateChanged: (_auth: unknown, heard: typeof online.signedIn) => (online.signedIn = heard),
	signOut: async () => {}
};

mock.module('#lib/firebase.ts', () => ({
	...real,
	configured: true,
	auth: async () => ({ auth: {}, authSdk }),
	firebase: async () => ({ db: {}, fs }),
	fileStore: async () => ({ storage: {}, st })
}));
