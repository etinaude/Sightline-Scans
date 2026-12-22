// The scans on this computer: what's saved in the library folder, and which kinds of it the Scans
// page shows. Kept here rather than in the page, so coming back from a scan finds the list without
// waiting for the server.
import { apiJson, building, message } from '#lib/api.ts';
import { localTime, savedText } from '#lib/format.ts';
import { EDITOR } from '#lib/mode.ts';
import { matcher, sorter, type LookT, type ScanTextT, type SortT } from '#lib/scanlist.ts';
import { tagWords } from '#lib/tags.ts';
import type { CloudScanT, ScanKindT, ScanT } from '#lib/types/types.ts';

// The kinds the filter offers; a scan still saving is shown with the final scans.
export const KINDS: { kind: ScanKindT; label: string }[] = [
	{ kind: 'final', label: 'Final scans' },
	{ kind: 'merge', label: 'Merges' },
	{ kind: 'session', label: 'Sessions' },
	{ kind: 'cloud', label: 'Other clouds' }
];
const filterKind = (s: ScanT) => (s.kind === 'saving' ? 'final' : s.kind);

// What the Scans page searches and filters a scan here by.
export const localText = (s: ScanT): ScanTextT => ({
	texts: [s.name, s.cave, s.notes, s.description, s.folder, ...tagWords(s.tags)],
	tags: s.tags
});

class Library {
	root = $state('');
	scans = $state.raw<ScanT[]>([]);
	loaded = $state(false);
	error = $state<string | null>(null);
	chosen = $state<ScanKindT[] | null>(null); // null: final scans if there are any, else all

	#watching = 0;

	get kinds(): ScanKindT[] {
		if (this.chosen) return this.chosen;
		return this.scans.some((s) => filterKind(s) === 'final') ? ['final'] : KINDS.map((k) => k.kind);
	}

	// The scan in this folder (relative to the library's), if it's here.
	inFolder(folder: string) {
		return this.scans.find((s) => s.folder === folder);
	}

	// The scan a published one was published from, if it's on this computer (the editor's only).
	sourceOf(scan: CloudScanT) {
		return EDITOR && scan.source ? this.inFolder(scan.source.folder) : undefined;
	}

	count(kind: ScanKindT) {
		return this.scans.filter((s) => filterKind(s) === kind).length;
	}

	toggle(kind: ScanKindT) {
		const now = this.kinds;
		this.chosen = now.includes(kind) ? now.filter((k) => k !== kind) : [...now, kind];
	}

	// The scans of the kinds chosen.
	get ofKinds(): ScanT[] {
		const kinds = this.kinds;
		return this.scans.filter((s) => kinds.includes(filterKind(s)));
	}

	// Those, searched, filtered and sorted as the Scans page asks.
	shown(look: LookT, sort: SortT): ScanT[] {
		const matches = matcher(look);
		return this.ofKinds
			.filter((s) => matches(localText(s)))
			.sort(
				sorter(sort, {
					time: (s) => s.modified ?? 0,
					points: (s) => s.points ?? 0
				})
			);
	}

	// For a page that needs the scans on this computer, which only the editor has: read once.
	load() {
		if (EDITOR && !this.loaded) void this.refresh();
	}

	async refresh() {
		try {
			const res = await apiJson<{ root: string; scans: ScanT[] }>('library');
			this.root = res.root;
			this.scans = res.scans;
			this.error = null;
		} catch (err) {
			this.error = message(err);
		} finally {
			this.loaded = true;
		}
	}

	// Look again now and then while the page is open: quickly while thumbnails are being made,
	// slowly otherwise (a scan saved from the Merge page then shows up).
	watch() {
		// Each watch its own: one stopped while its look was out, then started again, would
		// otherwise carry on beside the new one.
		const me = ++this.#watching;
		const on = () => me === this.#watching;
		let timer: ReturnType<typeof setTimeout> | undefined;
		// The first look even in a background tab (opened there, the list would stay empty).
		const tick = async (first = false) => {
			if (!on()) return;
			if (first || !document.hidden) await this.refresh();
			if (!on()) return;
			const busy = this.scans.some((s) => building(s.building));
			timer = setTimeout(tick, busy ? 2000 : 10000);
		};
		tick(true);
		return () => {
			if (on()) this.#watching++;
			clearTimeout(timer);
		};
	}
}

export const library = new Library();

// The id of a scan just saved, from its folder: its path in the library folder, base64url
// (library.py's make_id). Saved scans are always right in it, under an ASCII name.
export const savedId = (dir: string) =>
	btoa(dir.split('/').pop() ?? '')
		.replaceAll('+', '-')
		.replaceAll('/', '_')
		.replace(/=+$/, '');

export const KIND_LABEL: Record<ScanKindT, string> = {
	final: 'Final scan',
	merge: 'Merge',
	session: 'Session',
	cloud: 'Cloud file',
	saving: 'Saving…'
};

// When a scan was saved: as its report says (local time), or its folder's modified time.
export function when(s: ScanT) {
	if (s.saved) return savedText(s.saved);
	return s.modified ? localTime(new Date(s.modified * 1000)) : '';
}
