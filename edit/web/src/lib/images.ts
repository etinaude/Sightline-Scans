// Pictures made small enough to keep and to publish.

const PHOTO_SIZE = 1600; // pixels, the longer side of a photo at most
const THUMB = { width: 640, height: 400 }; // a scan's picture at most, in the cards' shape (16:10)

type PartOfT = [left: number, top: number, width: number, height: number];

// The middle of a picture, in a shape (its width over its height).
export const cropTo = (shape: number, width: number, height: number): PartOfT =>
	width / height > shape
		? [(width - height * shape) / 2, 0, height * shape, height]
		: [0, (height - width / shape) / 2, width, width / shape];

async function openPicture(file: File): Promise<ImageBitmap> {
	try {
		return await createImageBitmap(file, { imageOrientation: 'from-image' });
	} catch {
		throw new Error(`${file.name} isn't a picture this browser can read.`);
	}
}

// A photo (of the entrance, the cover, or for a marker) at most `size` pixels across, as WebP
// (JPEG in a browser that can't make WebP). Drawing it again also leaves out its EXIF, such as
// where a phone took it.
export async function smallPhoto(file: File, size = PHOTO_SIZE): Promise<Blob> {
	const img = await openPicture(file);
	const k = Math.min(1, size / Math.max(img.width, img.height));
	const canvas = document.createElement('canvas');
	canvas.width = Math.max(1, Math.round(img.width * k));
	canvas.height = Math.max(1, Math.round(img.height * k));
	const ctx = canvas.getContext('2d')!;
	ctx.imageSmoothingQuality = 'high';
	ctx.drawImage(img, 0, 0, canvas.width, canvas.height);
	img.close();
	const encode = (type: string, quality: number) =>
		new Promise<Blob | null>((resolve) => canvas.toBlob(resolve, type, quality));
	let blob = await encode('image/webp', 0.82);
	if (blob?.type !== 'image/webp') blob = await encode('image/jpeg', 0.85);
	if (!blob) throw new Error('Couldn’t make the photo smaller.');
	return blob;
}

// A scan's picture for the lists, as WebP (several times smaller than PNG, so a page of scans
// loads quickly), or PNG in a browser that can't make WebP. With its file name.
export function toThumb(canvas: HTMLCanvasElement): Promise<{ blob: Blob; name: string }> {
	return new Promise((resolve, reject) =>
		canvas.toBlob(
			(b) => {
				if (!b) return reject(new Error('Couldn’t make the picture.'));
				resolve({ blob: b, name: b.type === 'image/webp' ? 'thumb.webp' : 'thumb.png' });
			},
			'image/webp',
			0.82
		)
	);
}

function thumb(img: CanvasImageSource, [x, y, w, h]: PartOfT) {
	const k = Math.min(1, THUMB.width / w, THUMB.height / h);
	const canvas = document.createElement('canvas');
	canvas.width = Math.round(w * k);
	canvas.height = Math.round(h * k);
	canvas.getContext('2d')!.drawImage(img, x, y, w, h, 0, 0, canvas.width, canvas.height);
	return toThumb(canvas);
}

// A scan's picture from its 3D view, cropped to the cards' shape.
export const thumbFromView = (view: HTMLCanvasElement) =>
	thumb(view, cropTo(THUMB.width / THUMB.height, view.width, view.height));

// A scan's picture from a picture file, whole: the cards crop it.
export async function thumbFromFile(file: File) {
	const img = await openPicture(file);
	try {
		return await thumb(img, [0, 0, img.width, img.height]);
	} finally {
		img.close();
	}
}
