// A published scan's share.jpg: the picture its link shows when shared (Facebook, WhatsApp,
// Discord, Slack, X, iMessage), which the website's previews (functions/) point at. Its picture
// (the cover photo, else the view from above) under its name, 1200 × 630 as they all show it,
// and a JPEG under 300 kB, as some (WhatsApp) take nothing else or larger. Made again whenever
// the name or the picture may have changed: publishing, updating its info, a new picture.
import { firebase, fileStore } from '#lib/firebase.ts';
import { ready, SANS } from '#lib/fonts.ts';
import type { CloudScanT } from '#lib/types/types.ts';
import { cloudFile, deleteReplaced, IMMUTABLE, uploadFolder } from '#lib/upload.ts';

const W = 1200;
const H = 630;
const PAD = 64;
const MAX_BYTES = 300_000;

type ShareScanT = Pick<CloudScanT, 'id' | 'name' | 'cave' | 'files'>;

const pictureFile = (scan: ShareScanT) => scan.files.cover ?? scan.files.thumb;

// Whether a scan's share.jpg still does after a change to it: it shows the same.
export const sameShare = (a: ShareScanT, b: ShareScanT) =>
	a.name === b.name &&
	(a.cave ?? null) === (b.cave ?? null) &&
	pictureFile(a)?.path === pictureFile(b)?.path;

async function picture(scan: ShareScanT): Promise<ImageBitmap | null> {
	const url = pictureFile(scan)?.url;
	if (!url) return null;
	try {
		const res = await fetch(url);
		return res.ok ? await createImageBitmap(await res.blob()) : null;
	} catch {
		return null; // the picture is made without it
	}
}

// The text at the largest size from `big` down to `small` that fits the width, cut short with …
// if even the smallest doesn't.
function fitText(
	ctx: CanvasRenderingContext2D,
	text: string,
	weight: number,
	big: number,
	small: number
) {
	const width = W - 2 * PAD;
	for (let size = big; size >= small; size -= 4) {
		ctx.font = `${weight} ${size}px ${SANS}`;
		if (ctx.measureText(text).width <= width) return text;
	}
	let cut = text;
	while (cut.length > 1 && ctx.measureText(`${cut}…`).width > width) cut = cut.slice(0, -1);
	return `${cut.trimEnd()}…`;
}

async function draw(scan: ShareScanT): Promise<Blob> {
	const canvas = document.createElement('canvas');
	canvas.width = W;
	canvas.height = H;
	const ctx = canvas.getContext('2d')!;
	ctx.fillStyle = '#0d1014'; // the site's background
	ctx.fillRect(0, 0, W, H);
	const [img] = await Promise.all([picture(scan), ready(700), ready(500)]);
	if (img) {
		// Filling it, cropped to its shape, as the scans' cards show it.
		const k = Math.max(W / img.width, H / img.height);
		const [w, h] = [img.width * k, img.height * k];
		ctx.imageSmoothingQuality = 'high';
		ctx.drawImage(img, (W - w) / 2, (H - h) / 2, w, h);
		img.close();
	}
	// Dark under the words, so they read over any picture.
	const shade = ctx.createLinearGradient(0, H * 0.4, 0, H);
	shade.addColorStop(0, 'rgba(13, 16, 20, 0)');
	shade.addColorStop(1, 'rgba(13, 16, 20, 0.92)');
	ctx.fillStyle = shade;
	ctx.fillRect(0, 0, W, H);

	const sub = [scan.cave && scan.cave !== scan.name ? scan.cave : null, '3D lidar scan']
		.filter(Boolean)
		.join(' · ');
	ctx.textBaseline = 'alphabetic';
	ctx.fillStyle = '#3fb6a8'; // the accent
	ctx.fillText(fitText(ctx, sub, 500, 34, 26), PAD, H - PAD);
	ctx.fillStyle = '#e6e9ee';
	ctx.fillText(fitText(ctx, scan.name, 700, 76, 44), PAD, H - PAD - 56);

	for (const quality of [0.85, 0.75, 0.6, 0.45]) {
		const blob = await new Promise<Blob | null>((r) => canvas.toBlob(r, 'image/jpeg', quality));
		if (!blob) break;
		if (blob.size <= MAX_BYTES) return blob;
	}
	throw new Error('Couldn’t make the link picture small enough.');
}

// Make the scan's share.jpg, put it online in an upload folder of its own (so a link never gives a
// different file), point the document at it and delete the old one. The scan with it, or as it
// was if it couldn't be made: a scan without one is shown with its picture, which is enough for
// most sites.
export async function refreshShare<T extends ShareScanT>(scan: T): Promise<T> {
	try {
		const blob = await draw(scan);
		const [{ storage, st }, { db, fs }] = await Promise.all([fileStore(), firebase()]);
		const ref = st.ref(storage, `${uploadFolder(scan.id)}/share.jpg`);
		await st.uploadBytes(ref, blob, { contentType: 'image/jpeg', cacheControl: IMMUTABLE });
		const share = await cloudFile(st, ref, 'share.jpg', blob.size, 'image/jpeg');
		await fs.updateDoc(fs.doc(db, 'scans', scan.id), { 'files.share': share });
		void deleteReplaced([scan.files.share]);
		return { ...scan, files: { ...scan.files, share } };
	} catch {
		return scan;
	}
}
