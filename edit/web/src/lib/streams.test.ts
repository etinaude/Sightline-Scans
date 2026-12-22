import { expect, test } from 'bun:test';
import { fetchFile } from './streams.ts';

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
