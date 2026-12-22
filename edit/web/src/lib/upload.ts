// Uploads to Storage, each into an upload folder of its own (uploadFolder) and never over a file,
// so a link always gives the same bytes and can be cached for good (IMMUTABLE).
import type { StorageReference, UploadTask } from 'firebase/storage';
import { api } from '#lib/api.ts';
import { saveAs } from '#lib/files.ts';
import { fileStore, type StorageT } from '#lib/firebase.ts';
import { typeOf } from '#lib/info.ts';
import type { CloudFileT } from '#lib/types/types.ts';

export const IMMUTABLE = 'public, max-age=31536000, immutable';

export const uploadFolder = (docId: string) => `scans/${docId}/${Date.now().toString(36)}`;

// Settles when the upload ends, telling `sent` how many of its bytes have gone.
export const uploaded = (task: UploadTask, sent: (bytes: number) => void) =>
	new Promise<void>((resolve, reject) =>
		task.on('state_changed', (s) => sent(s.bytesTransferred), reject, resolve)
	);

type ProgressT = (bytes: number) => void;
export type StartedT = (task: { cancel(): boolean }) => void;

// Upload a file to `path` in Storage, resumably. `sent` hears how many of its bytes have gone, and
// `started` gets the task, to cancel it.
export async function sendFile(
	path: string,
	blob: Blob,
	meta: { contentType: string; contentDisposition?: string },
	sent: ProgressT = () => {},
	started: StartedT = () => {}
): Promise<CloudFileT> {
	const { storage, st } = await fileStore();
	const ref = st.ref(storage, path);
	const task = st.uploadBytesResumable(ref, blob, { ...meta, cacheControl: IMMUTABLE });
	started(task);
	await uploaded(task, sent);
	return cloudFile(st, ref, path.split('/').pop()!, blob.size, meta.contentType);
}

export const cloudFile = async (
	st: StorageT['st'],
	ref: StorageReference,
	name: string,
	size: number,
	contentType: string
): Promise<CloudFileT> => ({
	name,
	size,
	contentType,
	path: ref.fullPath,
	url: await st.getDownloadURL(ref)
});

// Delete files that nothing points at any more. Not to be waited for: what took their place is
// online, and one that can't be deleted only takes space until the scan is published again
// (cloud.svelte.ts removeUnused).
export async function deleteReplaced(files: readonly (CloudFileT | null | undefined)[]) {
	try {
		const { storage, st } = await fileStore();
		await Promise.all(files.map((f) => f && st.deleteObject(st.ref(storage, f.path))));
	} catch {
		// As above.
	}
}

// A photo from the local server, sent as it is: it was made small when it was added.
async function uploadImage(
	from: string,
	folder: string,
	name: string,
	sent?: ProgressT,
	started?: StartedT
): Promise<CloudFileT> {
	const blob = await (await api(from)).blob();
	const contentType = blob.type || (name.endsWith('.webp') ? 'image/webp' : 'image/jpeg');
	return sendFile(`${folder}/${name}`, blob, { contentType }, sent, started);
}

// One of the local scan's Info photos (INFO_PHOTOS, by its key), into an upload folder.
export const uploadPhoto = (
	scanId: string,
	key: string,
	folder: string,
	name: string,
	sent?: ProgressT,
	started?: StartedT
) => uploadImage(`library/${scanId}/info/${key}`, folder, name, sent, started);

// One of the markers' photos, into an upload folder's photos/.
export const uploadMarkerPhoto = (
	scanId: string,
	folder: string,
	name: string,
	sent?: ProgressT,
	started?: StartedT
) => uploadImage(`library/${scanId}/photos/${name}`, `${folder}/photos`, name, sent, started);

// One of the local scan's Info files, into an upload folder's files/, saved under its own name
// when downloaded.
export async function uploadAttachment(
	scanId: string,
	folder: string,
	name: string,
	sent?: ProgressT,
	started?: StartedT
): Promise<CloudFileT> {
	const blob = await (await api(`library/${scanId}/info/files/${encodeURIComponent(name)}`)).blob();
	const meta = { contentType: typeOf(name), contentDisposition: saveAs(name) };
	return sendFile(`${folder}/files/${name}`, blob, meta, sent, started);
}

// One of a compressed raw recording's files (publish.py recording), into an upload folder's
// raw/<id>/.
export async function uploadRecordingFile(
	id: string,
	folder: string,
	f: { name: string; contentType: string },
	sent?: ProgressT,
	started?: StartedT
): Promise<CloudFileT> {
	const blob = await (await api(`recordings/${id}/${f.name}`)).blob();
	const meta = { contentType: f.contentType, contentDisposition: saveAs(f.name) };
	return sendFile(`${folder}/raw/${id}/${f.name}`, blob, meta, sent, started);
}
