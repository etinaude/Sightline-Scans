// A published scan's link preview: its name, description and share.jpg (_lib/preview.ts).
import { preview, type ContextT } from '../_lib/preview.ts';

export const onRequestGet = (ctx: ContextT) => preview(ctx, String(ctx.params.slug ?? ''));
