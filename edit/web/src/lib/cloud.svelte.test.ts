import { beforeEach, expect, test } from 'bun:test';
import { online } from '../test-firebase.ts';
import { account } from './account.svelte.ts';
import { cloud } from './cloud.svelte.ts';
import type { CloudFileT } from './types/types.ts';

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

test('a new picture takes the place of the old one, and of the link picture made from it', async () => {
	const file = (name: string) => ({ name, path: `scans/a/1/${name}` }) as CloudFileT;
	const files = { raw: file('raw.laz'), thumb: file('thumb.webp'), share: file('share.jpg') };
	online.docs.set('a', { ...scan('Shown', true), files });
	for (const f of Object.values(files)) online.files.set(f.path, new Blob());
	await cloud.refresh();
	const thumb = { ...file('thumb.webp'), path: 'scans/a/2/thumb.webp' };
	const changed = await cloud.change(cloud.scans[0], { labels: ['one'] }, { thumb });
	const now = { labels: ['one'], files: { raw: files.raw, thumb, share: null } };
	expect(changed).toMatchObject(now);
	expect(cloud.scans[0]).toMatchObject(now);
	expect(online.docs.get('a')).toMatchObject(now);
	await Bun.sleep(0); // the old files go behind
	expect([...online.files.keys()]).toEqual([files.raw.path]);
});

test('a scan taken off the library says so when files of it are left', async () => {
	online.files.set('scans/a/1/raw.laz', new Blob());
	online.deleting = async () => {
		throw new Error('No connection');
	};
	expect((await cloud.remove('a'))?.text).toContain("It's off the online library");
	expect(online.docs.has('a')).toBe(false);
});
