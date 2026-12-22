// Who is signed in (Google, through Firebase), and whether they own the library: signing in is
// only for editing, and only the owner can edit. The security rules decide that, and the page
// learns it by trying to read meta/owner, which only the owner may read (so the owner's address
// isn't in the app). Anyone else who signs in is signed straight out again and shown how to ask
// for access (/access).
//
// The website loads sign-in only when the avatar is pressed, or at load when this browser was
// signed in as the owner last time. The editor always does: editing scans needs it.
import { goto } from '$app/navigation';
import { auth, configured, fbCode, fbMessage, firebase } from '#lib/firebase.ts';
import { EDITOR, EMULATORS } from '#lib/mode.ts';

export type UserT = { email: string | null; name: string | null; photo: string | null };

const SIGNED_IN = 'cave-scans:signed-in'; // localStorage: restore sign-in at load
const OWNER = 'cave-scans:owner'; // the user id last confirmed as the owner, for when offline

function stored(key: string) {
	try {
		return localStorage.getItem(key);
	} catch {
		return null;
	}
}

function store(key: string, value: string | null) {
	try {
		if (value === null) localStorage.removeItem(key);
		else localStorage.setItem(key, value);
	} catch {
		// Private browsing: it just won't be remembered.
	}
}

class Account {
	user = $state.raw<UserT | null>(null);
	owner = $state(false);
	ready = $state(false); // the first answer is in: signed in or not
	busy = $state(false);
	error = $state<string | null>(null);
	denied = $state<string | null>(null); // the address of someone who signed in but can't edit
	#listening: Promise<void> | null = null;
	#asked = false; // signing in was asked for just now (not restored at load)

	// Whether this person can change scans: the owner, or anyone using an editor that has no online
	// library to sign in to (its scans are all on this computer).
	get editing() {
		return this.owner || (EDITOR && !configured);
	}

	// Called by every page that shows sign-in or depends on it; only the first call does anything.
	start() {
		if (this.#listening || this.ready) return;
		if (!configured || (!EDITOR && !stored(SIGNED_IN))) {
			this.ready = true;
			return;
		}
		this.#listen().catch(() => {}); // shown through this.error
	}

	// Load sign-in and follow it.
	#listen() {
		this.#listening ??= (async () => {
			try {
				const { auth: a, authSdk } = await auth();
				if (EMULATORS) {
					// The end-to-end tests sign in as anyone (the auth emulator trusts unsigned tokens).
					(window as unknown as Record<string, unknown>).__testSignIn = (email: string) => {
						this.#asked = true;
						return authSdk.signInWithCredential(
							a,
							authSdk.GoogleAuthProvider.credential(
								JSON.stringify({ sub: email, email, email_verified: true })
							)
						);
					};
				}
				authSdk.getRedirectResult(a).then(
					(r) => r && (this.#asked = true),
					(err) => (this.error = fbMessage(err))
				);
				authSdk.onAuthStateChanged(a, (u) => this.#changed(u, authSdk.signOut.bind(null, a)));
			} catch (err) {
				this.#listening = null;
				this.error = fbMessage(err);
				this.ready = true;
				throw err;
			}
		})();
		return this.#listening;
	}

	async #changed(
		u: {
			uid: string;
			email: string | null;
			displayName: string | null;
			photoURL: string | null;
		} | null,
		signOut: () => Promise<void>
	) {
		const owner = u ? await this.#isOwner(u.uid) : false;
		if (u && !owner) {
			// Someone else: signing in gives them nothing, so don't leave them signed in.
			const asked = this.#asked;
			this.#asked = false;
			this.denied = u.email;
			this.user = null;
			this.owner = false;
			this.ready = true;
			store(SIGNED_IN, null);
			await signOut();
			if (asked) goto('/access');
			return;
		}
		this.#asked = false;
		this.user = u ? { email: u.email, name: u.displayName, photo: u.photoURL } : null;
		this.owner = owner;
		this.ready = true;
		store(SIGNED_IN, owner ? '1' : null);
	}

	// Refused: someone else. Can't ask (offline): whoever was the owner last time still is.
	async #isOwner(uid: string) {
		try {
			const { db, fs } = await firebase();
			await fs.getDoc(fs.doc(db, 'meta', 'owner'));
			store(OWNER, uid);
			return true;
		} catch (err) {
			if (fbCode(err) === 'permission-denied') return false;
			return stored(OWNER) === uid;
		}
	}

	async signIn() {
		this.busy = true;
		this.error = null;
		this.denied = null;
		try {
			await this.#listen();
			const { auth: a, authSdk } = await auth();
			const provider = new authSdk.GoogleAuthProvider();
			provider.setCustomParameters({ prompt: 'select_account' });
			this.#asked = true;
			try {
				await authSdk.signInWithPopup(a, provider);
			} catch (err) {
				// A blocked popup: go to Google's page instead, and come back signed in.
				if (fbCode(err) === 'auth/popup-blocked') await authSdk.signInWithRedirect(a, provider);
				else throw err;
			}
		} catch (err) {
			this.#asked = false;
			this.error = fbMessage(err);
		} finally {
			this.busy = false;
		}
	}

	async signOut() {
		try {
			const { auth: a, authSdk } = await auth();
			store(SIGNED_IN, null);
			await authSdk.signOut(a);
		} catch (err) {
			this.error = fbMessage(err);
		}
	}
}

export const account = new Account();
