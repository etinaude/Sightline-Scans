// The map pages' panel tabs: View and Info, and signed in to edit, Edit and Publish. The one open
// is kept in the page's URL (#tab=…), so a reload or a link comes back to it.
import { untrack } from 'svelte';
import { readHash, writeHash } from '#lib/hash.ts';
import { tools } from '#lib/tools.svelte.ts';

export type TabIdT = 'view' | 'info' | 'edit' | 'publish';
export type TabT = {
	id: TabIdT;
	label: string;
	href?: string; // a tab that's another page (the Publish page, and back from it)
	disabled?: boolean;
	title?: string;
};

export const VISITOR_TABS: TabT[] = [
	{ id: 'view', label: 'View' },
	{ id: 'info', label: 'Info' }
];

export const NO_PUBLISHING = 'Publishing needs the online library set up: see the README';

// The tab the URL asks for, when the page has it; else its first.
export function tabFromUrl(
	fallback: TabIdT,
	has: TabIdT[] = ['view', 'info', 'edit', 'publish']
): TabIdT {
	const t = readHash().get('tab') as TabIdT | null;
	return t && has.includes(t) ? t : fallback;
}

// A tab opened (or the page with its first): kept in the URL; a tool taking clicks stops (its
// buttons were in the tab left); and only where things are changed (Edit's levelling, and the
// markers on Publish, signed in) can the tools change them. For an effect, which follows only what
// it's given.
export function openedTab(tab: TabIdT, fallback: TabIdT, changing = tab === 'edit') {
	untrack(() => {
		writeHash({ tab: tab === fallback ? null : tab });
		tools.use('none');
		tools.lock(!changing);
	});
}
