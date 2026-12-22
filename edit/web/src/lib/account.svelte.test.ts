import { afterEach, beforeEach, expect, test } from 'bun:test';
import { online } from '../test-firebase.ts';
import { account } from './account.svelte.ts';

const owner = { uid: 'o1', email: 'owner@example.test', displayName: 'Owner', photoURL: null };

beforeEach(async () => {
	online.reset();
	account.start();
	await Bun.sleep(0); // sign-in loads
});
afterEach(() => online.signedIn(null));

test('who may read meta/owner is the owner; anyone else is signed out again', async () => {
	online.signedIn(owner);
	await Bun.sleep(0);
	expect(account).toMatchObject({ owner: true, ready: true, denied: null });
	online.reading = async () => {
		throw Object.assign(new Error(), { code: 'permission-denied' });
	};
	online.signedIn({ ...owner, uid: 'v1', email: 'visitor@example.test' });
	await Bun.sleep(0);
	expect(account).toMatchObject({ owner: false, user: null, denied: 'visitor@example.test' });
});

test('signing out is not undone by the check of who signed in ending later', async () => {
	let answer = () => {};
	online.reading = () => new Promise((resolve) => (answer = resolve));
	online.signedIn(owner);
	await Bun.sleep(0);
	online.signedIn(null);
	await Bun.sleep(0);
	expect(account.owner).toBe(false);
	answer();
	await Bun.sleep(0);
	expect(account).toMatchObject({ owner: false, user: null });
});
