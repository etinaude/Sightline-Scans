// The pictures on the Scans page's cards of published scans, each kept in its scan's document.
import { fetchFile } from '#lib/streams.ts';
import type { CloudFileT, CloudScanT } from '#lib/types/types.ts';

// The cards' shape (as ScanCard draws them), and the most a card's picture may weigh to be kept in
// its scan's document: Storage answers each file a second or two late, however small, and a list
// of documents shows such pictures at once. Every scan's comes with the list, so they stay small.
const CARD = { width: 480, height: 300, bytes: 10_000 };

// A scan's card picture, small enough for its document (CARD): a WebP from above as it is, else
// smaller and smaller copies until one fits (the last tried whatever it weighs). A photo is cropped
// to the card's shape first, as the card shows it.
async function cardPicture(blob: Blob, photo: boolean): Promise<Blob> {
	if (!photo && blob.type === 'image/webp' && blob.size <= CARD.bytes) return blob;
	const img = await createImageBitmap(blob);
	let [sx, sy, sw, sh] = [0, 0, img.width, img.height];
	if (photo) {
		const want = CARD.width / CARD.height;
		if (sw / sh > want) [sx, sw] = [(sw - sh * want) / 2, sh * want];
		else [sy, sh] = [(sh - sw / want) / 2, sw / want];
	}
	const canvas = document.createElement('canvas');
	const ctx = canvas.getContext('2d')!;
	ctx.imageSmoothingQuality = 'high';
	let out: Blob | null = null;
	try {
		for (const scale of [1, 0.75, 0.5])
			for (const quality of [0.7, 0.5]) {
				const k = Math.min(1, (CARD.width * scale) / sw, (CARD.height * scale) / sh);
				canvas.width = Math.max(1, Math.round(sw * k));
				canvas.height = Math.max(1, Math.round(sh * k));
				ctx.drawImage(img, sx, sy, sw, sh, 0, 0, canvas.width, canvas.height);
				out = await new Promise<Blob | null>((r) => canvas.toBlob(r, 'image/webp', quality));
				if (out && out.size <= CARD.bytes) return out;
			}
	} finally {
		img.close();
	}
	if (!out) throw new Error('Couldn’t make the picture.');
	return out;
}

// A scan's card picture: the file it shows (the cover, else the picture from above), and its small
// copy kept in the document when that was made from this very file (else null: a scan published
// before cards, or whose picture changed since).
export function cardOf(s: CloudScanT): { source: CloudFileT | null; card: CloudFileT | null } {
	const source = s.files.cover ?? s.files.thumb ?? null;
	const card = source && s.files.card?.path === source.path ? s.files.card : null;
	return { source, card };
}

// The card picture to keep in a scan's document, made from its file in Storage.
export async function cardFile(source: CloudFileT, photo: boolean): Promise<CloudFileT> {
	const blob = await cardPicture(
		new Blob([await fetchFile(source.url, false)], { type: source.contentType }),
		photo
	);
	const url = await new Promise<string>((resolve, reject) => {
		const reader = new FileReader();
		reader.onload = () => resolve(reader.result as string);
		reader.onerror = () => reject(reader.error);
		reader.readAsDataURL(blob);
	});
	return { name: 'card', size: blob.size, contentType: blob.type, path: source.path, url };
}
