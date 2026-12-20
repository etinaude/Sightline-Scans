// The front page's link preview: the site's own title, description and picture (_lib/preview.ts).
import { preview, type ContextT } from './_lib/preview.ts';

export const onRequestGet = (ctx: ContextT) => preview(ctx, null);
