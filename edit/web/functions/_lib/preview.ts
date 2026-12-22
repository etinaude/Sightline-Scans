// Link previews: what Facebook, WhatsApp, Discord, Slack, X and iMessage show for a link to the
// website. They don't run the app, so the page they're sent gets its title, description and
// picture written in here (Open Graph and Twitter tags): the site's own for its front page, a
// scan's for /scans/<slug>. Its document is read as any visitor reads it (public scans only,
// through Firestore's REST API), and if that fails the page goes out as it is.
//
// Cloudflare Pages runs this folder's files as Pages Functions (they must be in the project's
// root directory, edit/web, beside the build's output). Firebase's project ID is the
// Pages variable the build uses too.
import { assignSlugs, type SluggableT } from '../../src/lib/slug.ts';

export type EnvT = { VITE_FIREBASE_PROJECT_ID?: string };
export type ContextT = {
	request: Request;
	env: EnvT;
	params: Record<string, string | string[] | undefined>;
	next(): Promise<Response>;
	waitUntil(promise: Promise<unknown>): void;
};

// The Workers runtime's, which TypeScript's DOM types don't have.
type HandlerT = {
	element(e: { setInnerContent(s: string): void; append(s: string, o: object): void }): void;
};
declare const HTMLRewriter: {
	new (): {
		on(selector: string, handler: HandlerT): InstanceType<typeof HTMLRewriter>;
		transform(r: Response): Response;
	};
};
declare const caches: { default: Cache };

const SITE_NAME = 'Sightline Scans';
const SITE_DESCRIPTION =
	'3D lidar scans of caves, buildings and outdoor places, to view and download.';
const TTL = 300; // seconds the scans' list is kept, so a busy link isn't a query per visit
const DESCRIPTION_MAX = 200;

type ScanT = SluggableT & {
	cave: string | null;
	description: string;
	image: { url: string; sized: boolean } | null;
};

type MetaT = {
	title: string; // the page's <title>
	name: string; // og:title
	description: string;
	image: string;
	sized: boolean; // the image is 1200 × 630 (share.jpg, or the site's)
	url: string;
	type: 'website' | 'article';
};

// Firestore's REST form of a value: only the kinds read here.
type ValueT = {
	stringValue?: string;
	timestampValue?: string;
	mapValue?: { fields?: Record<string, ValueT> };
};

const FIELDS = [
	'name',
	'slug',
	'cave',
	'createdAt',
	'info.description',
	'files.share.url',
	'files.cover.url',
	'files.thumb.url'
];

function scanOf(doc: { name: string; fields?: Record<string, ValueT> }): ScanT {
	const get = (path: string) =>
		path.split('.').reduce<ValueT | undefined>((v, k) => v?.mapValue?.fields?.[k], {
			mapValue: { fields: doc.fields }
		});
	const str = (path: string) => get(path)?.stringValue ?? null;
	const share = str('files.share.url');
	const other = str('files.cover.url') ?? str('files.thumb.url');
	return {
		id: doc.name.split('/').pop()!,
		name: str('name') ?? '',
		slug: str('slug'),
		public: true,
		createdAt: Date.parse(get('createdAt')?.timestampValue ?? '') || 0,
		cave: str('cave'),
		description: str('info.description') ?? '',
		image: share ? { url: share, sized: true } : other ? { url: other, sized: false } : null
	};
}

// Every public scan, as #lib/slug.ts needs them to find one by its slug; kept a few minutes.
async function publicScans(ctx: ContextT, project: string): Promise<ScanT[]> {
	const key = new Request(`https://firestore.cache/${project}/public-scans`);
	const hit = await caches.default.match(key);
	if (hit) return hit.json();
	const res = await fetch(
		`https://firestore.googleapis.com/v1/projects/${project}/databases/(default)/documents:runQuery`,
		{
			method: 'POST',
			headers: { 'content-type': 'application/json' },
			body: JSON.stringify({
				structuredQuery: {
					from: [{ collectionId: 'scans' }],
					// Rules aren't filters: a visitor asks only for public scans, or is refused.
					where: {
						fieldFilter: {
							field: { fieldPath: 'public' },
							op: 'EQUAL',
							value: { booleanValue: true }
						}
					},
					select: { fields: FIELDS.map((fieldPath) => ({ fieldPath })) }
				}
			})
		}
	);
	if (!res.ok) throw new Error(`Firestore answered ${res.status}`);
	const rows: { document?: Parameters<typeof scanOf>[0] }[] = await res.json();
	const scans = rows.flatMap((r) => (r.document ? [scanOf(r.document)] : []));
	ctx.waitUntil(
		caches.default.put(
			key,
			new Response(JSON.stringify(scans), {
				headers: { 'content-type': 'application/json', 'cache-control': `max-age=${TTL}` }
			})
		)
	);
	return scans;
}

const cut = (text: string) => {
	const flat = text.replace(/\s+/g, ' ').trim();
	if (flat.length <= DESCRIPTION_MAX) return flat;
	return `${flat.slice(0, DESCRIPTION_MAX).replace(/\s+\S*$/, '')}…`;
};

const escape = (s: string) =>
	s.replace(/&/g, '&amp;').replace(/"/g, '&quot;').replace(/</g, '&lt;').replace(/>/g, '&gt;');

function tags(m: MetaT): string {
	const meta = (attr: 'name' | 'property', key: string, value: string) =>
		`<meta ${attr}="${key}" content="${escape(value)}">`;
	return [
		meta('name', 'description', m.description),
		`<link rel="canonical" href="${escape(m.url)}">`,
		meta('property', 'og:site_name', SITE_NAME),
		meta('property', 'og:type', m.type),
		meta('property', 'og:title', m.name),
		meta('property', 'og:description', m.description),
		meta('property', 'og:url', m.url),
		meta('property', 'og:image', m.image),
		meta('property', 'og:image:alt', m.name),
		...(m.sized
			? [
					meta('property', 'og:image:type', 'image/jpeg'),
					meta('property', 'og:image:width', '1200'),
					meta('property', 'og:image:height', '630')
				]
			: []),
		meta('name', 'twitter:card', 'summary_large_image'),
		meta('name', 'twitter:title', m.name),
		meta('name', 'twitter:description', m.description),
		meta('name', 'twitter:image', m.image)
	].join('');
}

// The page at this address with its preview written in: the site's (`key` null) or the scan's at
// /scans/<key>, by its slug or (older links) its doc's id, which is sent on to its slug.
export async function preview(ctx: ContextT, key: string | null): Promise<Response> {
	const url = new URL(ctx.request.url);
	const project = ctx.env.VITE_FIREBASE_PROJECT_ID;
	const site = `${url.origin}/preview.jpg`;
	let meta: MetaT = {
		title: SITE_NAME,
		name: SITE_NAME,
		description: SITE_DESCRIPTION,
		image: site,
		sized: true,
		url: `${url.origin}/`,
		type: 'website'
	};
	if (key !== null) {
		if (!project) return ctx.next();
		let scans: ScanT[];
		try {
			scans = await publicScans(ctx, project);
		} catch {
			return ctx.next(); // the app finds it, or says it can't
		}
		const slugs = assignSlugs(scans);
		const scan = scans.find((s) => slugs.get(s.id) === key) ?? scans.find((s) => s.id === key);
		if (!scan) return ctx.next(); // hidden, or no such scan: the app says so
		const slug = slugs.get(scan.id)!;
		// Not permanent: a renamed scan's slug changes.
		if (slug !== key) return Response.redirect(`${url.origin}/scans/${slug}${url.search}`, 302);
		meta = {
			title: `${scan.name} · ${SITE_NAME}`,
			name: scan.name,
			description:
				cut(scan.description) ||
				`A 3D lidar scan of ${scan.cave ?? scan.name}, to view in the browser and download.`,
			image: scan.image?.url ?? site,
			sized: scan.image ? scan.image.sized : true,
			url: `${url.origin}/scans/${slug}`,
			type: 'article'
		};
	}
	const page = await ctx.next();
	if (!page.ok || !page.headers.get('content-type')?.includes('text/html')) return page;
	return new HTMLRewriter()
		.on('title', { element: (e) => e.setInnerContent(meta.title) })
		.on('head', { element: (e) => e.append(tags(meta), { html: true }) })
		.transform(page);
}
