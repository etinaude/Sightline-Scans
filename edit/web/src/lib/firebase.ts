// The online library's Firebase services: loaded only when first needed (so the editor's merging
// and local scans don't wait for them), and pointed at the local emulators in an emulator build
// (see #lib/mode.ts), which use a demo project that can't reach the real one.
//
// The web config comes from edit/web/.env (kept out of git, see .env.example), or on Cloudflare
// Pages from the project's variables. Without it the online library is simply off.
//
// Signing in (only the owner can edit) loads Auth when it's first asked for: a visitor who never
// signs in reads the public scans without it.
import type { FirebaseApp } from 'firebase/app';
import type * as AuthSdk from 'firebase/auth';
import type * as StoreSdk from 'firebase/firestore/lite';
import type * as StorageSdk from 'firebase/storage';
import { EDITOR, EMULATORS } from '#lib/mode.ts';

const env = import.meta.env;
const CONFIG = EMULATORS
	? {
			apiKey: 'demo-key',
			authDomain: 'localhost',
			projectId: 'demo-cave-mapping',
			storageBucket: 'demo-cave-mapping.appspot.com',
			appId: 'demo'
		}
	: {
			apiKey: env.VITE_FIREBASE_API_KEY,
			authDomain: env.VITE_FIREBASE_AUTH_DOMAIN,
			projectId: env.VITE_FIREBASE_PROJECT_ID,
			storageBucket: env.VITE_FIREBASE_STORAGE_BUCKET,
			messagingSenderId: env.VITE_FIREBASE_MESSAGING_SENDER_ID,
			appId: env.VITE_FIREBASE_APP_ID
		};

export const configured = Boolean(CONFIG.apiKey && CONFIG.projectId && CONFIG.storageBucket);
export const NOT_SET_UP = EDITOR
	? "The online library isn't set up in this copy of the editor: edit/web/.env needs the Firebase config (see edit/web/.env.example)."
	: 'The online library isn’t set up on this website: it was built without the Firebase config.';

export type SignInT = { auth: AuthSdk.Auth; authSdk: typeof AuthSdk };
export type BaseT = { app: FirebaseApp; db: StoreSdk.Firestore; fs: typeof StoreSdk };
export type StorageT = { storage: StorageSdk.FirebaseStorage; st: typeof StorageSdk };

// Loaded on the first call and shared after; a failed load (offline) is tried again next time.
function once<T>(load: () => Promise<T>): () => Promise<T> {
	let loading: Promise<T> | undefined;
	return () => {
		if (!loading) {
			loading = load();
			loading.catch(() => (loading = undefined));
		}
		return loading;
	};
}

const loadBase = once(async (): Promise<BaseT> => {
	const [{ initializeApp }, fs] = await Promise.all([
		import('firebase/app'),
		import('firebase/firestore/lite')
	]);
	const app = initializeApp(CONFIG);
	const db = fs.initializeFirestore(app, { ignoreUndefinedProperties: true });
	// Refusals are expected (is this the owner? a hidden scan?) and handled; don't log them.
	fs.setLogLevel('error');
	if (EMULATORS) fs.connectFirestoreEmulator(db, '127.0.0.1', 8080);
	return { app, db, fs };
});

// The scans' documents: what every page of the library needs.
export function firebase(): Promise<BaseT> {
	if (!configured) return Promise.reject(new Error(NOT_SET_UP));
	return loadBase();
}

// Google sign-in. Firestore picks it up whenever it arrives, so requests made after it carry it.
export const auth = once(async (): Promise<SignInT> => {
	const [{ app }, authSdk] = await Promise.all([firebase(), import('firebase/auth')]);
	const auth = authSdk.getAuth(app);
	if (EMULATORS)
		authSdk.connectAuthEmulator(auth, 'http://127.0.0.1:9099', { disableWarnings: true });
	return { auth, authSdk };
});

// Files: only the owner uploads or deletes; viewers fetch them by their links.
export const fileStore = once(async (): Promise<StorageT> => {
	const [{ app }, st] = await Promise.all([firebase(), import('firebase/storage')]);
	const store = st.getStorage(app);
	if (EMULATORS) st.connectStorageEmulator(store, '127.0.0.1', 9199);
	return { storage: store, st };
});

// A Firebase error's code, such as 'permission-denied'.
export const fbCode = (err: unknown) => (err as { code?: string } | null)?.code;

// Firebase's errors, in words for people.
export function fbMessage(err: unknown): string {
	const code = fbCode(err) ?? '';
	const known: Record<string, string> = {
		'permission-denied': 'Only the owner can do that (or the scan is hidden).',
		'storage/unauthorized': 'Only the owner can do that.',
		'storage/canceled': 'Cancelled',
		'storage/retry-limit-exceeded': 'The connection kept failing. Check it and try again.',
		'storage/quota-exceeded': 'The storage quota is used up.',
		unavailable: "Can't reach the online library: are you online?",
		'auth/popup-closed-by-user': 'Sign-in was closed before it finished.',
		'auth/cancelled-popup-request': 'Sign-in was closed before it finished.',
		'auth/network-request-failed': "Can't reach Google to sign in: are you online?",
		'auth/unauthorized-domain': EDITOR
			? 'Sign-in only works from http://localhost (not 127.0.0.1): open the editor as ./run.sh edit does.'
			: "Sign-in isn't allowed from this address yet: add it to Firebase Authentication's authorized domains."
	};
	const short = code.replace(/^firestore\//, '');
	if (known[short]) return known[short];
	return err instanceof Error ? err.message : String(err);
}
