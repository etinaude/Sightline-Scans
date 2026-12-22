// The link previews, on Bun's HTMLRewriter, with Firestore and the Workers cache stubbed out.
import { afterEach, beforeEach, describe, expect, spyOn, test } from 'bun:test';
import { preview, type ContextT } from './preview.ts';

const ORIGIN = 'https://scans.example.test';
const PAGE = '<html><head><title>App</title></head><body></body></html>';

type DocT = { id: string; name: string; slug?: string; files?: Record<string, string> };

// A runQuery answer, in Firestore's REST form, for these scans.
function answer(docs: DocT[]) {
	const str = (s: string) => ({ stringValue: s });
	const map = (fields: object) => ({ mapValue: { fields } });
	return docs.map((d) => ({
		document: {
			name: `projects/p/databases/(default)/documents/scans/${d.id}`,
			fields: {
				name: str(d.name),
				...(d.slug ? { slug: str(d.slug) } : {}),
				createdAt: { timestampValue: '2026-01-01T00:00:00Z' },
				files: map(
					Object.fromEntries(
						Object.entries(d.files ?? {}).map(([k, url]) => [k, map({ url: str(url) })])
					)
				)
			}
		}
	}));
}

let stored: Map<string, Response>;
let pending: Promise<unknown>[];
let fetched: ReturnType<typeof spyOn<typeof globalThis, 'fetch'>> | undefined;

beforeEach(() => {
	stored = new Map();
	pending = [];
	const cache = {
		match: async (r: Request) => stored.get(r.url)?.clone(),
		put: async (r: Request, res: Response) => void stored.set(r.url, res)
	};
	Object.assign(globalThis, { caches: { default: cache } });
});

afterEach(() => {
	delete (globalThis as { caches?: unknown }).caches;
	fetched?.mockRestore();
	fetched = undefined;
});

// Firestore's answer to every query: these scans, or (null) an error.
function serve(docs: DocT[] | null) {
	fetched?.mockRestore();
	fetched = spyOn(globalThis, 'fetch').mockImplementation((async () =>
		docs ? Response.json(answer(docs)) : new Response('', { status: 503 })) as typeof fetch);
	return fetched;
}

async function open(key: string | null) {
	const ctx: ContextT = {
		request: new Request(`${ORIGIN}${key === null ? '/' : `/scans/${key}`}`),
		env: { VITE_FIREBASE_PROJECT_ID: 'p' },
		params: {},
		next: async () => new Response(PAGE, { headers: { 'content-type': 'text/html' } }),
		waitUntil: (p) => void pending.push(p)
	};
	const res = await preview(ctx, key);
	await Promise.all(pending);
	return res;
}

const meta = (html: string, key: string) =>
	new RegExp(`<meta (?:name|property)="${key}" content="([^"]*)">`).exec(html)?.[1];

describe('preview', () => {
	test("the front page gets the site's own", async () => {
		const html = await (await open(null)).text();
		expect(html).toContain('<title>Sightline Scans</title>');
		expect(meta(html, 'og:image')).toBe(`${ORIGIN}/preview.jpg`);
	});

	test("a scan's gets its name and share.jpg, at its size", async () => {
		serve([{ id: 'a', name: 'Swildon', files: { share: 'https://f/share.jpg' } }]);
		const html = await (await open('swildon')).text();
		expect(html).toContain('<title>Swildon · Sightline Scans</title>');
		expect(meta(html, 'og:image')).toBe('https://f/share.jpg');
		expect(meta(html, 'og:image:width')).toBe('1200');
	});

	test('without share.jpg, its cover photo before its thumbnail, at no stated size', async () => {
		serve([
			{ id: 'a', name: 'One', files: { cover: 'https://f/cover.webp', thumb: 'https://f/t.webp' } },
			{ id: 'b', name: 'Two', files: { thumb: 'https://f/t.webp' } }
		]);
		const one = await (await open('one')).text();
		expect(meta(one, 'og:image')).toBe('https://f/cover.webp');
		expect(meta(one, 'og:image:width')).toBeUndefined();
		expect(meta(await (await open('two')).text(), 'og:image')).toBe('https://f/t.webp');
	});

	test("an old link by the document's id is sent on to its slug", async () => {
		serve([{ id: 'abc', name: 'Swildon', slug: 'swildon-hole' }]);
		const res = await open('abc');
		expect(res.status).toBe(302);
		expect(res.headers.get('location')).toBe(`${ORIGIN}/scans/swildon-hole`);
	});

	test('a scan not found, or Firestore failing, leaves the page as it is', async () => {
		serve([]);
		expect(await (await open('nothing')).text()).toBe(PAGE);
		stored.clear();
		serve(null);
		expect(await (await open('swildon')).text()).toBe(PAGE);
	});

	test('the scans are asked for once in a while, not on every visit', async () => {
		const fetched = serve([{ id: 'a', name: 'Swildon' }]);
		await open('swildon');
		await open('swildon');
		expect(fetched).toHaveBeenCalledTimes(1);
	});
});
