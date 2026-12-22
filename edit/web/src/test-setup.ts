// Loaded before `bun test` (bunfig.toml), so it can test the state modules (*.svelte.ts): compiles
// their runes as Vite does, as the editor's build, and stands in for what they need of a page.
import { plugin } from 'bun';
import { mock } from 'bun:test';
import { compileModule } from 'svelte/compiler';

const typescript = new Bun.Transpiler({ loader: 'ts' });
plugin({
	name: 'svelte modules',
	setup(build) {
		build.onLoad({ filter: /\.svelte\.ts$/ }, async ({ path }) => {
			const source = typescript.transformSync(await Bun.file(path).text());
			const { js } = compileModule(source, { filename: path, generate: 'client' });
			return { contents: js.code, loader: 'js' };
		});
	}
});

Object.assign(globalThis, {
	__EDITOR__: true,
	__EMULATORS__: false,
	document: { querySelector: () => null }, // api.ts looks for the server's token
	location: { hash: '', pathname: '/', search: '' }
});
mock.module('$app/navigation', () => ({
	goto() {},
	replaceState(url: string) {
		location.hash = url.startsWith('#') ? url : '';
	}
}));
