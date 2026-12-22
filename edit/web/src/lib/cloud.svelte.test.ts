import { beforeEach, expect, test } from 'bun:test';
import { online } from '../test-firebase.ts';
import { account } from './account.svelte.ts';
import { cloud } from './cloud.svelte.ts';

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
