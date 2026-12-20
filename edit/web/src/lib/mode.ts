// Which app this build is. The same pages are built twice (see vite.config.ts):
// - the website (`bun run build`, into build/): the public scan library on Cloudflare Pages. Anyone
//   browses, views and downloads the published scans; the owner can sign in there to edit the
//   online library's details.
// - the editor (`bun run build:editor`, into build-editor/, built by edit/edit.sh and served
//   by its local server): merging, finishing, the scans on this computer, and the owner's sign-in
//   to publish scans and manage the online library.
// Either can use the local Firebase emulators instead of the real project (the modes ending in
// "emulators"; see publish/firebase.sh).
//
// vite.config.ts puts true or false in place of these names, so each build leaves out the other
// app's code (Firebase Auth, the local server's calls) altogether.
export const EDITOR: boolean = __EDITOR__;
export const EMULATORS: boolean = __EMULATORS__;

// The website's address (VITE_SITE_URL), for links to a published scan; '' when it isn't set.
export const SITE: string = (import.meta.env.VITE_SITE_URL ?? '').replace(/\/+$/, '');
