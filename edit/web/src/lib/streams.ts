// Downloads: a file by its link, and byte streams, counting what comes and gunzipping.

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

// Fetch a file by its link, gunzipping a .gz one (the view's points and walls are stored gzipped),
// saying how many bytes have come so far. Fails once `signal` aborts it.
export async function fetchFile(
	url: string,
	gzipped: boolean,
	{ onProgress, signal }: { onProgress?: (bytes: number) => void; signal?: AbortSignal } = {}
): Promise<ArrayBuffer> {
	let res: Response;
	try {
		res = await fetch(url, { signal });
	} catch {
		throw new Error("Can't download the scan's files: are you online?");
	}
	if (!res.ok) throw new Error(`Couldn't download the scan's files (${res.status})`);
	if (!res.body) return res.arrayBuffer();
	let body: ReadableStream<Uint8Array> = res.body;
	if (onProgress) {
		let bytes = 0;
		body = counted(body, (n) => onProgress((bytes += n)));
	}
	if (gzipped) body = gunzip(body);
	return new Response(body).arrayBuffer();
}
