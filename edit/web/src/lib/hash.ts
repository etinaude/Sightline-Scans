// State kept in the page's URL after the #, so a reload (or a bookmark) comes back to it: the
// merge job, and the camera and colouring. replaceState, never pushState: Back must not step
// through camera moves.
import { replaceState } from '$app/navigation';

export const readHash = () => new URLSearchParams(location.hash.slice(1));

// Set (or with null, drop) some entries, keeping the rest.
export function writeHash(entries: Record<string, string | null>) {
	const params = readHash();
	for (const [k, v] of Object.entries(entries)) {
		if (v === null) params.delete(k);
		else params.set(k, v);
	}
	const hash = params.toString().replaceAll('%2C', ',');
	replaceState(hash ? `#${hash}` : location.pathname + location.search, {});
}
