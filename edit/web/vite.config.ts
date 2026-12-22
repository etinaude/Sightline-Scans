import adapter from '@sveltejs/adapter-static';
import { sveltekit } from '@sveltejs/kit/vite';
import { vitePreprocess } from '@sveltejs/vite-plugin-svelte';
import { defineConfig } from 'vite';

// A single-page app, built as one of two apps (src/lib/mode.ts):
// - the website (the default mode, or "emulators") into build/, for Cloudflare Pages;
// - the editor (mode "editor" or "editor-emulators") into build-editor/, which edit.sh's
//   Python server serves, putting the run's token into its index.html (see server.py).
export default defineConfig(({ mode }) => {
	const editor = mode === 'editor' || mode === 'editor-emulators';
	const out = editor ? 'build-editor' : 'build';
	return {
		define: {
			__EDITOR__: JSON.stringify(editor),
			__EMULATORS__: JSON.stringify(mode.endsWith('emulators'))
		},
		plugins: [
			sveltekit({
				preprocess: vitePreprocess(),
				adapter: adapter({ pages: out, assets: out, fallback: 'index.html' }),
				// Not the default _app for the website: Cloudflare keeps pages it once answered under those
				// names, for a year (static/_headers). The editor's server knows _app.
				appDir: editor ? '_app' : 'app',
				// Only the website works offline (src/service-worker/index.ts). The editor is the local
				// server's, rebuilt under it as the code changes, so a cached copy would only be stale.
				serviceWorker: { register: !editor }
			})
		],
		css: {
			preprocessorOptions: {
				scss: { loadPaths: ['src/lib/styles'] }
			}
		},
		build: {
			target: 'es2022',
			chunkSizeWarningLimit: 1000 // three.js is most of it
		}
	};
});
