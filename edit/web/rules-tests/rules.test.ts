// The Firestore and Storage rules (publish/*.rules), tested on the emulators.
//
// Run them with publish/firebase.sh test (or bun run test:rules): it renders the rules
// for owner@example.test and starts the emulators around this file. Without the emulators these
// tests are skipped.
import {
	assertFails,
	assertSucceeds,
	initializeTestEnvironment,
	type RulesTestContext,
	type RulesTestEnvironment
} from '@firebase/rules-unit-testing';
import {
	afterAll,
	beforeAll,
	beforeEach,
	describe,
	expect,
	setDefaultTimeout,
	test
} from 'bun:test';
import { readFileSync } from 'node:fs';
import { initializeApp, deleteApp } from 'firebase/app';
import {
	connectAuthEmulator,
	getAuth,
	GoogleAuthProvider,
	signInWithCredential
} from 'firebase/auth';
import {
	connectFirestoreEmulator,
	doc,
	getDoc,
	getFirestore,
	setDoc,
	setLogLevel,
	terminate
} from 'firebase/firestore';

const PROJECT = 'demo-cave-mapping';
const BUCKET = `gs://${PROJECT}.appspot.com`; // the emulator's default bucket, as the app uses
const OWNER = 'owner@example.test';
const haveEmulators = Boolean(
	process.env.FIREBASE_EMULATOR_HUB || process.env.FIRESTORE_EMULATOR_HOST
);

setDefaultTimeout(30_000);
setLogLevel('error'); // not a warning for every write the rules refuse, as they should

function rules(name: string): string {
	const text = readFileSync(
		new URL(`../../../publish/.generated/${name}`, import.meta.url),
		'utf8'
	);
	if (!text.includes(`'${OWNER}'`)) {
		throw new Error(`${name} isn't rendered for ${OWNER}: run publish/firebase.sh test`);
	}
	return text;
}

// A scan document as the app writes it.
function scan(over: Record<string, unknown> = {}): Record<string, unknown> {
	return {
		name: 'Bench test',
		cave: 'Bench',
		notes: null,
		labels: ['session_a', 'session_b'],
		public: true,
		savedAt: '2026-12-06 10:12:33',
		createdAt: new Date(),
		updatedAt: new Date(),
		points: 4_123_456,
		smallPoints: 150_000,
		spacing: 5,
		levelled: true,
		walls: { triangles: 1000 },
		trims: 2,
		markers: [{ name: 'Sump', note: '', p: [1, 2, 3] }],
		merge: { files: [{ label: 'session_a', index: 0, points_used: 10, fit: 0.01 }] },
		view: { shown: 150_000, labels: ['session_a', 'session_b'] },
		mesh: null,
		source: { folder: '/x', kind: 'final', key: 'k' },
		files: { raw: { path: 'scans/x/u/raw.laz', size: 1 } },
		format: 1,
		...over
	};
}

// The Info tab's part, as publishing writes it.
function info(over: Record<string, unknown> = {}): Record<string, unknown> {
	return {
		description: 'A shakehole by the wall, then a crawl.',
		tags: ['wet', 'squeeze'],
		entrance: { lat: 51.23, lon: -2.35, alt: null },
		entranceApprox: true,
		...over
	};
}

function without(key: string): Record<string, unknown> {
	const d = scan();
	delete d[key];
	return d;
}

describe.skipIf(!haveEmulators)('rules', () => {
	let env: RulesTestEnvironment;
	let owner: RulesTestContext;
	let stranger: RulesTestContext; // signed in, but not the owner
	let unverified: RulesTestContext; // the owner's email, not verified
	let anon: RulesTestContext;

	beforeAll(async () => {
		env = await initializeTestEnvironment({
			projectId: PROJECT,
			firestore: { rules: rules('firestore.rules') },
			storage: { rules: rules('storage.rules') }
		});
		owner = env.authenticatedContext('owner', { email: OWNER, email_verified: true });
		stranger = env.authenticatedContext('stranger', {
			email: 'someone@example.test',
			email_verified: true
		});
		unverified = env.authenticatedContext('unverified', { email: OWNER, email_verified: false });
		anon = env.unauthenticatedContext();
	});

	afterAll(async () => {
		await env?.cleanup();
	});

	describe('Firestore scans', () => {
		const db = (c: RulesTestContext) => c.firestore();

		beforeEach(async () => {
			await env.clearFirestore();
			await env.withSecurityRulesDisabled(async (c) => {
				await db(c)
					.doc('scans/pub')
					.set(scan({ name: 'Public one' }));
				await db(c)
					.doc('scans/hid')
					.set(scan({ name: 'Hidden one', public: false }));
			});
		});

		test('the owner creates, updates and deletes', async () => {
			const ref = db(owner).doc('scans/new');
			await assertSucceeds(ref.set(scan()));
			await assertSucceeds(ref.update({ name: 'Renamed', public: false, updatedAt: new Date() }));
			await assertSucceeds(ref.delete());
			await assertSucceeds(db(owner).doc('scans/pub').update({ public: false, notes: 'Wet' }));
		});

		test('a scan published before spacing (with percent) still reads and changes', async () => {
			const old = scan({ name: 'Older one', percent: 3 });
			delete old.spacing;
			await env.withSecurityRulesDisabled((c) => db(c).doc('scans/old').set(old));
			await assertSucceeds(db(anon).doc('scans/old').get());
			await assertSucceeds(
				db(owner).doc('scans/old').update({ name: 'Renamed', public: false, updatedAt: new Date() })
			);
			await assertSucceeds(db(owner).doc('scans/new').set(old));
		});

		test('a spacing to the millimetre, and the files added to its Info', async () => {
			const file = (name: string) => ({ name, path: `scans/a/u/files/${name}`, size: 9 });
			await assertSucceeds(
				db(owner)
					.doc('scans/a')
					.set(scan({ spacing: 2.5, attachments: [] }))
			);
			await assertSucceeds(
				db(owner)
					.doc('scans/b')
					.set(scan({ spacing: 0.5 }))
			);
			await assertSucceeds(
				db(owner)
					.doc('scans/c')
					.set(scan({ spacing: 100 }))
			);
			await assertSucceeds(
				db(owner)
					.doc('scans/a')
					.update({ attachments: [file('Survey.pdf'), file('notes.txt')], notes: 'Wet' })
			);
			await assertFails(
				db(stranger)
					.doc('scans/pub')
					.update({ attachments: [file('x.pdf')] })
			);
		});

		test('its raw recordings', async () => {
			const rec = { id: '1797027586467716554', name: 'trip 1', duration_s: 1960, files: [] };
			await assertSucceeds(
				db(owner)
					.doc('scans/r')
					.set(scan({ recordings: [rec] }))
			);
			await assertSucceeds(db(owner).doc('scans/r').update({ recordings: [] }));
			await assertFails(
				db(stranger)
					.doc('scans/pub')
					.update({ recordings: [rec] })
			);
		});

		test('a slug, given at publishing or stored alone on an older scan', async () => {
			await assertSucceeds(
				db(owner)
					.doc('scans/s')
					.set(scan({ slug: 'somerset-house-2' }))
			);
			await assertSucceeds(db(owner).doc('scans/pub').update({ slug: 'public-one' }));
			await assertSucceeds(
				db(owner)
					.doc('scans/l')
					.set(scan({ slug: `${'a'.repeat(58)}-2` }))
			);
			await assertFails(db(stranger).doc('scans/pub').update({ slug: 'mine' }));
			await assertFails(db(anon).doc('scans/pub').update({ slug: 'mine' }));
		});

		test('a start view, set at publishing or cleared on republishing', async () => {
			const startView = {
				position: [1, 2, 3.5],
				target: [0, 0, 0],
				projection: 'plan',
				height: 12
			};
			await assertSucceeds(db(owner).doc('scans/v').set(scan({ startView })));
			await assertSucceeds(db(owner).doc('scans/v').set(scan()));
			await assertFails(db(stranger).doc('scans/pub').update({ startView }));
		});

		test('the owner creates a document with only the required fields', async () => {
			await assertSucceeds(
				db(owner).doc('scans/min').set({ name: 'x', public: true, files: {}, view: {}, format: 1 })
			);
		});

		test("the owner writes a scan's info, and changes it alone", async () => {
			await assertSucceeds(
				db(owner)
					.doc('scans/i1')
					.set(scan({ info: info() }))
			);
			await assertSucceeds(
				db(owner)
					.doc('scans/i2')
					.set(
						scan({
							info: info({
								entrance: { lat: -33.9123456, lon: 18.4, alt: 1203.5 },
								entranceApprox: false
							})
						})
					)
			);
			await assertSucceeds(
				db(owner)
					.doc('scans/i3')
					.set(scan({ info: info({ entrance: null }) }))
			);
			await assertSucceeds(
				db(owner)
					.doc('scans/i4')
					.set(scan({ info: null }))
			);
			await assertSucceeds(
				db(owner)
					.doc('scans/pub')
					.update({
						info: info({ tags: [] }),
						'files.entrance': { path: 'scans/pub/u2/entrance.webp', size: 9 },
						'files.cover': { path: 'scans/pub/u2/cover.webp', size: 9 },
						updatedAt: new Date()
					})
			);
			await assertFails(db(stranger).doc('scans/pub').update({ info: info() }));
			await assertFails(db(anon).doc('scans/pub').update({ info: info() }));
		});

		test('a signed-in non-owner writes nothing', async () => {
			await assertFails(db(stranger).doc('scans/new').set(scan()));
			await assertFails(db(stranger).doc('scans/pub').update({ name: 'Mine now' }));
			await assertFails(db(stranger).doc('scans/pub').delete());
		});

		test("the owner's email without email_verified writes nothing", async () => {
			await assertFails(db(unverified).doc('scans/new').set(scan()));
			await assertFails(db(unverified).doc('scans/pub').delete());
		});

		test('anonymous writes nothing', async () => {
			await assertFails(db(anon).doc('scans/new').set(scan()));
			await assertFails(db(anon).doc('scans/pub').delete());
		});

		test('anonymous gets a public scan but not a hidden one', async () => {
			await assertSucceeds(db(anon).doc('scans/pub').get());
			await assertFails(db(anon).doc('scans/hid').get());
			await assertFails(db(stranger).doc('scans/hid').get());
			await assertFails(db(unverified).doc('scans/hid').get());
		});

		test('anonymous lists only with where(public == true)', async () => {
			const got = await assertSucceeds(
				db(anon).collection('scans').where('public', '==', true).get()
			);
			expect(got.docs.map((d) => d.id)).toEqual(['pub']);
			await assertFails(db(anon).collection('scans').get());
			await assertFails(db(anon).collection('scans').where('public', '==', false).get());
		});

		test('the owner lists everything', async () => {
			const got = await assertSucceeds(db(owner).collection('scans').get());
			expect(got.docs.map((d) => d.id).sort()).toEqual(['hid', 'pub']);
		});

		const invalid: [string, Record<string, unknown>][] = [
			['an extra key', scan({ extra: 1 })],
			['a missing name', without('name')],
			['a missing files', without('files')],
			['an empty name', scan({ name: '' })],
			['a 201-character name', scan({ name: 'x'.repeat(201) })],
			['a non-bool public', scan({ public: 'yes' })],
			['format 2', scan({ format: 2 })],
			['a 201-character cave', scan({ cave: 'x'.repeat(201) })],
			['5001 characters of notes', scan({ notes: 'x'.repeat(5001) })],
			['257 labels', scan({ labels: Array(257).fill('l') })],
			['2001 markers', scan({ markers: Array(2001).fill({ name: 'm', note: '', p: [0, 0, 0] }) })],
			['files that is a string', scan({ files: 'raw.laz' })],
			['points that is a float', scan({ points: 1.5 })],
			['a spacing that is a string', scan({ spacing: '5' })],
			['a slug with capitals', scan({ slug: 'Somerset-House' })],
			['a slug with spaces', scan({ slug: 'somerset house' })],
			['a slug ending in a dash', scan({ slug: 'somerset-' })],
			['an empty slug', scan({ slug: '' })],
			['a slug of 61 characters', scan({ slug: 'a'.repeat(61) })],
			['a spacing of 0', scan({ spacing: 0 })],
			['a spacing of 0.4 cm', scan({ spacing: 0.4 })],
			['a spacing of 101 cm', scan({ spacing: 101 })],
			['attachments that is a string', scan({ attachments: 'survey.pdf' })],
			['101 attachments', scan({ attachments: Array(101).fill({ path: 'x', size: 1 }) })],
			['recordings that is a string', scan({ recordings: 'bag' })],
			['51 recordings', scan({ recordings: Array(51).fill({ id: '1', files: [] }) })],
			['a percent that is a string', scan({ percent: '3' })],
			['a start view that is a string', scan({ startView: 'top' })],
			[
				'a start view with two coordinates',
				scan({ startView: { position: [1, 2], target: [0, 0, 0], projection: '3d', height: 5 } })
			],
			[
				'a start view looking sideways',
				scan({
					startView: { position: [1, 2, 3], target: [0, 0, 0], projection: 'side', height: 5 }
				})
			],
			['walls that is a string', scan({ walls: 'yes' })],
			['info that is a string', scan({ info: 'wet' })],
			['info with an extra key', scan({ info: info({ photo: 'x.webp' }) })],
			['5001 characters of description', scan({ info: info({ description: 'x'.repeat(5001) }) })],
			['33 tags', scan({ info: info({ tags: Array(33).fill('wet') }) })],
			['tags that is a string', scan({ info: info({ tags: 'wet' }) })],
			['an entrance at latitude 91', scan({ info: info({ entrance: { lat: 91, lon: 0 } }) })],
			['an entrance at longitude -181', scan({ info: info({ entrance: { lat: 0, lon: -181 } }) })],
			['an entrance without a longitude', scan({ info: info({ entrance: { lat: 1 } }) })],
			['an entrance that is a string', scan({ info: info({ entrance: '51.2, -2.3' }) })],
			[
				'an altitude that is a string',
				scan({ info: info({ entrance: { lat: 1, lon: 2, alt: 'high' } }) })
			],
			[
				'an entrance with an extra key',
				scan({ info: info({ entrance: { lat: 1, lon: 2, alt: null, name: 'x' } }) })
			],
			['entranceApprox that is a string', scan({ info: info({ entranceApprox: 'yes' }) })]
		];
		for (const [what, data] of invalid) {
			test(`the owner can't write a document with ${what}`, async () => {
				await assertFails(db(owner).doc('scans/bad').set(data));
			});
		}

		test("the owner can't update a document into an invalid one", async () => {
			await assertFails(db(owner).doc('scans/pub').update({ format: 2 }));
			await assertFails(db(owner).doc('scans/pub').update({ extra: true }));
		});
	});

	describe('Firestore meta/owner and the rest', () => {
		const db = (c: RulesTestContext) => c.firestore();

		test('meta/owner is readable by the owner only, and written by nobody', async () => {
			await assertSucceeds(db(owner).doc('meta/owner').get()); // not there: still allowed
			await assertFails(db(owner).doc('meta/owner').set({ since: new Date() }));
			await assertFails(db(stranger).doc('meta/owner').get());
			await assertFails(db(unverified).doc('meta/owner').get());
			await assertFails(db(anon).doc('meta/owner').get());
			await assertFails(db(stranger).doc('meta/owner').set({ x: 1 }));
		});

		test('everything else is denied, even to the owner', async () => {
			await assertFails(db(owner).doc('meta/other').get());
			await assertFails(db(owner).doc('users/x').set({ a: 1 }));
			await assertFails(db(anon).doc('users/x').get());
			await assertFails(db(owner).doc('scans/pub/sub/x').set({ a: 1 }));
		});
	});

	describe('Storage', () => {
		const ref = (c: RulesTestContext, path: string) => c.storage(BUCKET).ref(path);
		const bytes = () => new Uint8Array([1, 2, 3, 4]);
		const allowed = [
			'raw.laz',
			'raw.las',
			'raw.pcd',
			'raw.ply',
			'small.ply',
			'small.pcd',
			'small.laz',
			'view.bin.gz',
			'mesh.bin.gz',
			'thumb.png',
			'thumb.webp',
			'entrance.webp',
			'entrance.jpg',
			'cover.webp',
			'cover.jpg',
			'share.jpg'
		];

		test('the owner writes every allowed name, and reads and lists them', async () => {
			for (const name of allowed) {
				await assertSucceeds(ref(owner, `scans/s1/u1/${name}`).put(bytes()));
			}
			await assertSucceeds(ref(owner, 'scans/s1/u1/raw.laz').getMetadata());
			await assertSucceeds(ref(owner, 'scans/s1/u1/raw.laz').getDownloadURL());
			const files = await assertSucceeds(ref(owner, 'scans/s1/u1').listAll());
			expect(files.items.map((i) => i.name).sort()).toEqual([...allowed].sort());
			const folders = await assertSucceeds(ref(owner, 'scans/s1').listAll());
			expect(folders.prefixes.map((p) => p.name)).toEqual(['u1']);
		});

		test('a non-owner writes nothing, and nobody else reads or lists', async () => {
			await assertSucceeds(ref(owner, 'scans/s2/u1/raw.laz').put(bytes()));
			await assertFails(ref(stranger, 'scans/s2/u1/raw.laz').put(bytes()));
			await assertFails(ref(stranger, 'scans/s2/u2/thumb.png').put(bytes()));
			await assertFails(ref(unverified, 'scans/s2/u2/thumb.png').put(bytes()));
			await assertFails(ref(anon, 'scans/s2/u2/thumb.png').put(bytes()));
			await assertFails(ref(anon, 'scans/s2/u1/raw.laz').getMetadata());
			await assertFails(ref(anon, 'scans/s2/u1/raw.laz').getDownloadURL());
			await assertFails(ref(stranger, 'scans/s2/u1/raw.laz').getMetadata());
			await assertFails(ref(anon, 'scans/s2/u1').listAll());
			await assertFails(ref(stranger, 'scans/s2').listAll());
		});

		test("anyone fetches a file through the owner's download-token URL", async () => {
			await assertSucceeds(ref(owner, 'scans/s5/u1/thumb.png').put(bytes()));
			const url = await ref(owner, 'scans/s5/u1/thumb.png').getDownloadURL();
			const res = await fetch(url);
			expect(res.status).toBe(200);
			expect([...new Uint8Array(await res.arrayBuffer())]).toEqual([...bytes()]);
			const tokenless = await fetch(url.replace(/&token=[^&]*/, ''));
			expect(tokenless.status).toBe(403);
		});

		test('bad file names and paths outside scans/{id}/{upload}/ are denied', async () => {
			for (const path of [
				'scans/s3/u1/raw.zip',
				'scans/s3/u1/index.html',
				'scans/s3/u1/thumb.png.exe',
				'scans/s3/u1/RAW.LAZ',
				'scans/s3/u1/xraw.laz',
				'scans/s3/u1/entrance.png',
				'scans/s3/u1/entrance.webp.html',
				'scans/s3/raw.laz',
				'scans/s3/u1/deeper/raw.laz',
				'other/s3/u1/raw.laz',
				'raw.laz'
			]) {
				await assertFails(ref(owner, path).put(bytes()));
			}
		});

		test("the files added to a scan's Info: any safe name, the owner's alone", async () => {
			for (const name of ['Survey 2026.pdf', 'notes', 'Café (2).txt', 'x'.repeat(120)]) {
				await assertSucceeds(ref(owner, `scans/s6/u1/files/${name}`).put(bytes()));
			}
			await assertSucceeds(ref(owner, 'scans/s6/u1/files/notes').getMetadata());
			await assertSucceeds(ref(owner, 'scans/s6/u1/files/notes').delete());
			const listed = await assertSucceeds(ref(owner, 'scans/s6/u1').listAll());
			expect(listed.prefixes.map((p) => p.name)).toEqual(['files']);
			await assertFails(ref(stranger, 'scans/s6/u1/files/a.pdf').put(bytes()));
			await assertFails(ref(anon, 'scans/s6/u1/files/a.pdf').put(bytes()));
			await assertFails(ref(anon, 'scans/s6/u1/files/Survey 2026.pdf').getMetadata());
			await assertFails(ref(stranger, 'scans/s6/u1/files/Survey 2026.pdf').delete());
			for (const name of ['.hidden', 'trailing.', 'trailing ', 'a:b.pdf', 'a|b', 'x'.repeat(481)]) {
				await assertFails(ref(owner, `scans/s6/u1/files/${name}`).put(bytes()));
			}
			await assertFails(ref(owner, 'scans/s6/u1/files/deeper/a.pdf').put(bytes()));
			await assertFails(ref(owner, 'scans/s6/files/a.pdf').put(bytes()));
		});

		test("a scan's marker photos: WebP or JPEG under the editor's names, the owner's alone", async () => {
			const put = (c: RulesTestContext, name: string, contentType = 'image/webp') =>
				ref(c, `scans/s7/u1/photos/${name}`).put(bytes(), { contentType });
			await assertSucceeds(put(owner, '0a1b2c3d4e5f.webp'));
			await assertSucceeds(put(owner, '0a1b2c3d4e5f.jpg', 'image/jpeg'));
			await assertSucceeds(ref(owner, 'scans/s7/u1/photos/0a1b2c3d4e5f.webp').getMetadata());
			await assertSucceeds(ref(owner, 'scans/s7/u1/photos/0a1b2c3d4e5f.jpg').delete());
			await assertFails(put(stranger, 'aa.webp'));
			await assertFails(put(anon, 'aa.webp'));
			await assertFails(ref(anon, 'scans/s7/u1/photos/0a1b2c3d4e5f.webp').getMetadata());
			for (const name of ['a.png', 'a.webp.html', '.webp', 'a b.webp', 'x'.repeat(41) + '.jpg'])
				await assertFails(put(owner, name));
			await assertFails(put(owner, 'a.webp', 'text/html'));
			await assertFails(ref(owner, 'scans/s7/u1/photos/deeper/a.webp').put(bytes()));
		});

		test("its raw recordings: by their id, metadata.yaml and .mcap.zst files, the owner's alone", async () => {
			const at = 'scans/s8/u1/raw/1797027586467716554';
			await assertSucceeds(ref(owner, `${at}/metadata.yaml`).put(bytes()));
			await assertSucceeds(ref(owner, `${at}/bag_0.mcap.zst`).put(bytes()));
			await assertSucceeds(ref(owner, `${at}/bag_0.mcap.zst`).getMetadata());
			await assertSucceeds(ref(owner, `${at}/metadata.yaml`).delete());
			await assertFails(ref(stranger, `${at}/bag_1.mcap.zst`).put(bytes()));
			await assertFails(ref(anon, `${at}/bag_0.mcap.zst`).getMetadata());
			for (const name of ['bag_0.mcap', 'a.zst', 'x.html', 'a b.mcap.zst', 'metadata.yml'])
				await assertFails(ref(owner, `${at}/${name}`).put(bytes()));
			await assertFails(ref(owner, 'scans/s8/u1/raw/trip/bag_0.mcap.zst').put(bytes()));
			await assertFails(ref(owner, `${at}/deeper/bag_0.mcap.zst`).put(bytes()));
		});

		test('the owner deletes; others cannot', async () => {
			await assertSucceeds(ref(owner, 'scans/s4/u1/view.bin.gz').put(bytes()));
			await assertFails(ref(stranger, 'scans/s4/u1/view.bin.gz').delete());
			await assertFails(ref(anon, 'scans/s4/u1/view.bin.gz').delete());
			await assertSucceeds(ref(owner, 'scans/s4/u1/view.bin.gz').delete());
		});
	});

	// The app's emulator sign-in: a Google credential whose "ID token" is plain JSON, which only the
	// auth emulator accepts. It must give a token the rules take for the owner.
	describe('auth emulator', () => {
		test('a JSON Google credential signs in as a verified owner the rules accept', async () => {
			const authHost = process.env.FIREBASE_AUTH_EMULATOR_HOST;
			const fsHost = process.env.FIRESTORE_EMULATOR_HOST;
			if (!authHost || !fsHost) throw new Error('the auth and Firestore emulators must be running');
			const app = initializeApp({ projectId: PROJECT, apiKey: 'demo-key' }, 'credential-test');
			try {
				const auth = getAuth(app);
				connectAuthEmulator(auth, `http://${authHost}`, { disableWarnings: true });
				const cred = GoogleAuthProvider.credential(
					JSON.stringify({ sub: 'owner-e2e', email: OWNER, email_verified: true })
				);
				const { user } = await signInWithCredential(auth, cred);
				expect(user.email).toBe(OWNER);
				expect(user.emailVerified).toBe(true);
				const claims = (await user.getIdTokenResult()).claims;
				expect(claims.email_verified).toBe(true);
				const db = getFirestore(app);
				const colon = fsHost.lastIndexOf(':');
				connectFirestoreEmulator(db, fsHost.slice(0, colon), Number(fsHost.slice(colon + 1)));
				await assertSucceeds(getDoc(doc(db, 'meta/owner')));
				await assertSucceeds(setDoc(doc(db, 'scans/e2e'), scan()));
				await terminate(db);
			} finally {
				await deleteApp(app);
			}
		});
	});
});
