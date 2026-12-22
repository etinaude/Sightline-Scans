import { beforeEach, expect, test } from 'bun:test';
import { online } from '../test-firebase.ts';
import { account } from './account.svelte.ts';
import { cloud, fetchFile } from './cloud.svelte.ts';

const scan = (name: string, isPublic: boolean) => ({
	name,
	public: isPublic,
	files: { share: {} }
});

beforeEach(() => {
	online.reset();
	online.docs.set('a', scan('Shown', true));
	online.docs.set('b', scan('Hidden', false));
});

test('visitors are listed the public scans, the owner all of them', async () => {
	account.owner = false;
	await cloud.refresh();
	expect(cloud.scans.map((s) => s.name)).toEqual(['Shown']);
	account.owner = true;
	await cloud.refresh();
	expect(cloud.scans.map((s) => s.name)).toEqual(['Shown', 'Hidden']);
});

test('a slow read does not take the place of a later one', async () => {
	account.owner = false;
	let answer = () => {};
	online.listing = () => new Promise((resolve) => (answer = resolve));
	const visitors = cloud.refresh();
	await Bun.sleep(0);
	online.listing = async () => {};
	account.owner = true; // signed in while it was read
	await cloud.refresh();
	answer();
	await visitors;
	expect(cloud.scans).toHaveLength(2);
	expect(cloud.asOwner).toBe(true);
});

test('a download given up on stops', async () => {
	globalThis.fetch = Bun.fetch; // another file's tests stand in for it
	const { promise: stopped, resolve } = Promise.withResolvers<void>();
	using server = Bun.serve({
		port: 0,
		fetch() {
			const body = new ReadableStream({
				start: (c) => c.enqueue(new Uint8Array(1024)),
				cancel: () => resolve()
			});
			return new Response(body);
		}
	});
	const left = new AbortController();
	const download = fetchFile(server.url.href, false, {
		onProgress: () => left.abort(),
		signal: left.signal
	});
	await expect(download).rejects.toThrow();
	await stopped;
});

test('a scan from before slugs is found, though the list could not be read before', async () => {
	account.owner = false;
	online.docs.clear();
	await cloud.refresh();
	online.docs.set('a', scan('Shown', true)); // published since
	online.listing = async () => {
		throw new Error('No connection');
	};
	await cloud.refresh();
	expect(cloud.error).not.toBeNull();
	online.listing = async () => {};
	expect((await cloud.find('shown'))?.id).toBe('a');
	expect(cloud.error).toBeNull();
});
