// What the Scans page is showing: the search, the tags chosen, the order, and how far down it was
// scrolled. Kept here rather than in the page, so coming back from a scan finds the list as it was
// left; the page keeps its address saying the same, so it can be shared.
import { isType } from '#lib/info.ts';
import { fromQuery, toQuery, type QueryT, type SortT } from '#lib/scanlist.ts';

class Browse {
	search = $state('');
	tags = $state.raw<readonly string[]>([]);
	sort = $state<SortT>('newest');
	scrollTop = 0;

	query = $derived(toQuery(this, this.sort));
	// The tags that aren't types: what the Filters panel chooses.
	filters = $derived(this.tags.filter((t) => !isType(t)));
	active = $derived(this.search.trim() !== '' || this.tags.length > 0);

	// Several types can be chosen here, unlike on a scan: they show the scans of any of them.
	toggle(id: string) {
		this.tags = this.tags.includes(id) ? this.tags.filter((t) => t !== id) : [...this.tags, id];
	}

	everyType() {
		this.tags = this.filters;
	}

	clearFilters() {
		this.tags = this.tags.filter(isType);
	}

	clear() {
		this.search = '';
		this.tags = [];
	}

	// As the address says, if it says anything.
	read(query: QueryT) {
		const from = fromQuery(query);
		if (!from) return;
		this.search = from.search;
		this.tags = from.tags;
		this.sort = from.sort;
	}
}

export const browse = new Browse();
