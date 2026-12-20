// Byte streams of downloads: counting what comes, and gunzipping.

// The same bytes, telling `each` how many each piece had; with a signal, stopping when it aborts.
export const counted = (
	body: ReadableStream<Uint8Array>,
	each: (bytes: number) => void,
	signal?: AbortSignal
) =>
	body.pipeThrough(
		new TransformStream<Uint8Array, Uint8Array>({
			transform(chunk, out) {
				signal?.throwIfAborted();
				each(chunk.byteLength);
				out.enqueue(chunk);
			}
		})
	);

// The cast: TypeScript's DOM types don't yet see a DecompressionStream as bytes in, bytes out.
export const gunzip = (body: ReadableStream<Uint8Array>) =>
	body.pipeThrough(
		new DecompressionStream('gzip') as unknown as TransformStream<Uint8Array, Uint8Array>
	);
