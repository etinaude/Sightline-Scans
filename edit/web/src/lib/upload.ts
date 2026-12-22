// Uploads to Storage: the editor's of a local scan's files, to publish it or update it online,
// and (IMMUTABLE, uploadFolder, uploaded) the online Edit tab's replacement files. Each writes
// into a folder of its own (uploadFolder) and never overwrites a file, so a link always gives the
// same file and browsers may cache it for good.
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

// Upload a file to `path` in Storage, resumably. `sent` hears how many of its bytes have gone, and
// `started` gets the task, to cancel it.
export async function sendFile(
	path: string,
	blob: Blob,
	meta: { contentType: string; contentDisposition?: string },
	sent: (bytes: number) => void = () => {},
	started: (task: { cancel(): boolean }) => void = () => {}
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

type ProgressT = (bytes: number) => void;
type StartedT = (task: { cancel(): boolean }) => void;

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
	sent: (bytes: number) => void = () => {},
	started: (task: { cancel(): boolean }) => void = () => {}
): Promise<CloudFileT> {
	const blob = await (await api(`library/${scanId}/info/files/${encodeURIComponent(name)}`)).blob();
	const { storage, st } = await fileStore();
	const ref = st.ref(storage, `${folder}/files/${name}`);
	const contentType = typeOf(name);
	const task = st.uploadBytesResumable(ref, blob, {
		contentType,
		cacheControl: IMMUTABLE,
		contentDisposition: saveAs(name)
	});
	started(task);
	await uploaded(task, sent);
	return cloudFile(st, ref, name, blob.size, contentType);
}
