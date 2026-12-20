// The website's service worker (the editor doesn't register it: vite.config.ts), so the installed
// app starts at once, and with no signal. It keeps only the app itself: the scans, their pictures
// and the library come from Firebase and the map tiles from OpenStreetMap, other sites it leaves to
// the browser, so a big scan never fills the phone's storage twice.
import { version } from '$app/env';
import { assets, immutable } from '$app/manifest';
import { self as sw } from '$app/service-worker';

// One cache per deploy: a new deploy fills its own and the old one is dropped once it takes over.
const CACHE = `app-${version}`;
// The manifest's paths are relative to the site's root, where this worker is.
const here = (path: string) => new URL(path, sw.location.href).pathname;
// The page every address is (a single-page app), as Cloudflare Pages serves it for any of them.
const SHELL = here('./');
// _headers is Cloudflare's, not served.
const APP = [SHELL, ...[...immutable, ...assets].map((f) => here(f.path))].filter(
	(f) => !f.endsWith('/_headers')
);
const appFiles = new Set(APP);

sw.addEventListener('install', (event) => {
	// Takes over straight away, rather than once every tab of the old version has closed, so a
	// deploy reaches the next page load.
	event.waitUntil(
		caches
			.open(CACHE)
			.then((cache) => cache.addAll(APP))
			.then(() => sw.skipWaiting())
	);
});

sw.addEventListener('activate', (event) => {
	event.waitUntil(
		caches
			.keys()
			.then((keys) => Promise.all(keys.filter((k) => k !== CACHE).map((k) => caches.delete(k))))
			.then(() => sw.clients.claim())
	);
});

sw.addEventListener('fetch', (event) => {
	const req = event.request;
	const url = new URL(req.url);
	if (req.method !== 'GET' || url.origin !== sw.location.origin) return;

	if (req.mode === 'navigate') {
		// The network's page first, so a deploy shows as soon as it's live; the kept one offline.
		event.respondWith(
			fetch(req).catch(async () => (await caches.match(SHELL)) ?? Response.error())
		);
	} else if (appFiles.has(url.pathname)) {
		// This deploy's files never change under their names.
		event.respondWith(caches.match(url.pathname).then((hit) => hit ?? fetch(req)));
	}
});
