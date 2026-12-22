// The editor's calls to edit.sh's local server. Every call carries the token the server put
// in the page. The website has no local server, so it never makes them.
import type { BuildStateT, BuildT, MarkerDetailsT, SavedMarkerT } from '#lib/types/types.ts';

let token: string | undefined;

function getToken(): string {
	token ??= document.querySelector<HTMLMetaElement>('meta[name=token]')?.content ?? '';
	return token;
}

export const message = (err: unknown) => (err instanceof Error ? err.message : String(err));

type OptionsT = { method?: string; json?: unknown; blob?: Blob };

export async function api(
	path: string,
	{ method = 'GET', json, blob }: OptionsT = {}
): Promise<Response> {
	const headers: Record<string, string> = { 'X-Token': getToken() };
	let body: string | Blob | undefined;
	if (json !== undefined) {
		headers['Content-Type'] = 'application/json';
		body = JSON.stringify(json);
	} else if (blob) {
		headers['Content-Type'] = blob.type || 'application/octet-stream';
		body = blob;
	}
	let res: Response;
	try {
		res = await fetch(`/api/${path}`, { method, headers, body });
	} catch {
		throw new Error("Can't reach the editor. Is ./run.sh edit still running in its terminal?");
	}
	if (!res.ok) {
		const body = await res.text().catch(() => '');
		throw new Error(serverError(body, `${res.status} ${res.statusText}`));
	}
	return res;
}

// The server's {"error": …} message, or the fallback when the body isn't one.
function serverError(body: string, fallback: string): string {
	try {
		return JSON.parse(body).error || fallback;
	} catch {
		return fallback;
	}
}

export const apiJson = async <T>(path: string, options?: OptionsT): Promise<T> =>
	(await api(path, options)).json();

export const apiBuffer = async (path: string): Promise<ArrayBuffer> =>
	(await api(path)).arrayBuffer();

// A link the browser can follow by itself (a download, an image), so the token goes in the query.
export const tokenUrl = (path: string) =>
	`/api/${path}${path.includes('?') ? '&' : '?'}t=${encodeURIComponent(getToken())}`;

export const downloadUrl = (jobId: string, name: string) =>
	tokenUrl(`jobs/${jobId}/download/${name}`);

export const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

// Whether the server is still at it (a scan's view files, a publish copy, a recording).
export const building = (state: BuildStateT | null | undefined) =>
	state === 'queued' || state === 'running';

// Ask after a build every `everyMs` until it ends, from its first answer; `busy` hears each answer
// while it's under way. Stops early, with the last answer, once `going` says it isn't wanted.
export async function pollBuild<T extends { state: BuildStateT }>(
	first: T,
	again: () => Promise<T>,
	{
		everyMs,
		going = () => true,
		busy = () => {}
	}: { everyMs: number; going?: () => boolean; busy?: (b: T) => void }
): Promise<T> {
	let b = first;
	while (going() && building(b.state)) {
		busy(b);
		await sleep(everyMs);
		if (going()) b = await again();
	}
	return b;
}

// What a scan's build under way is at, beside its progress: `starting` until it says.
export const buildText = (b: BuildT | null, starting: string) =>
	b?.state === 'queued' ? 'Waiting for another scan to finish…' : (b?.log ?? starting);

// Where a scan's markers are (tools.svelte.ts MarkerStoreT): their photos, only shown; or, on the
// Publish page, kept in the scan's folder as they're changed (info.py), each change answered with
// the markers as the scan's details have them.
export const scanPhotos = (scanId: string) => ({
	url: (name: string) => tokenUrl(`library/${scanId}/photos/${name}`)
});

export const scanMarkers = (scanId: string, saved: (markers: MarkerDetailsT) => void) => ({
	...scanPhotos(scanId),
	add: async (photo: Blob) =>
		(await apiJson<{ name: string }>(`library/${scanId}/photos`, { method: 'POST', blob: photo }))
			.name,
	save: async (markers: SavedMarkerT[]) =>
		saved(
			await apiJson<MarkerDetailsT>(`library/${scanId}/markers`, {
				method: 'PUT',
				json: { markers }
			})
		)
});

// PUT a file with progress: XMLHttpRequest, because fetch can't report upload progress.
export function putFile(path: string, file: File, label: string, onProgress: (f: number) => void) {
	const xhr = new XMLHttpRequest();
	const done = new Promise<void>((resolve, reject) => {
		xhr.open('PUT', `/api/${path}`);
		xhr.setRequestHeader('X-Token', getToken());
		xhr.setRequestHeader('X-Label', encodeURIComponent(label));
		xhr.upload.onprogress = (e) => {
			if (e.lengthComputable) onProgress(e.loaded / e.total);
		};
		xhr.onload = () => {
			if (xhr.status === 200) return resolve();
			reject(new Error(serverError(xhr.responseText, xhr.statusText)));
		};
		xhr.onerror = () => reject(new Error('Upload failed: is ./run.sh edit still running?'));
		xhr.onabort = () => reject(new Error('Removed'));
		xhr.send(file);
	});
	return { done, abort: () => xhr.abort() };
}
