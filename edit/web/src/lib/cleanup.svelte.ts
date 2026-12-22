// Cleaning up the map being edited: strays, ghosts, an area drawn round, or an end of the
// recording. Each is marked red in the view first, then deleted (a step on the server, which Undo
// takes back) or let go. One at a time.
import { apiBuffer, message } from '#lib/api.ts';
import { session } from '#lib/session.svelte.ts';
import { tools } from '#lib/tools.svelte.ts';
import type { CleanupT } from '#lib/types/types.ts';
import { view } from '#lib/view.svelte.ts';
import { choose, type OutlineT } from '#lib/viewer/area.ts';

// finish.py's STRENGTHS: a stray's byte has bit i set when the i-th takes it.
const STRENGTHS = ['light', 'normal', 'strong'];
// How sure a ghost must be to go (of 255), from the slider's least to its most; it starts at a
// level the tests hold to what walls it spares (SURE in tests/test_ghosts.py).
const [SUREST, LEAST_SURE, SURE] = [153, 13, 0.3 * 255];
const SHORTEST = 0.005; // the least of the timeline a cut leaves

export const AMOUNTS = {
	strays: { max: STRENGTHS.length - 1, step: 1, start: 1 },
	ghosts: { max: 1, step: 0.01, start: (SUREST - SURE) / (SUREST - LEAST_SURE) }
};

class Cleanup {
	kind = $state<CleanupT | null>(null);
	count = $state(0); // points marked, of those shown
	looking = $state(false); // the server is finding strays or ghosts
	amount = $state(0); // how much of what it found to take: the slider's
	taking = $state(false); // drawing takes away from the area, rather than adding
	outlines = $state.raw<OutlineT[]>([]);
	range = $state.raw<[number, number]>([0, 1]); // the part of the timeline a cut keeps

	#marks: Uint8Array<ArrayBuffer> | null = null;
	#found: Uint8Array | null = null;
	#run = 0; // a search's answer is for this only while it's the same

	constructor() {
		view.onNewPoints = () => this.clear();
	}

	get busy() {
		return session.busy;
	}

	// Points marked, of all the map's: the view shows only some of a very big one's.
	get total() {
		const h = view.header;
		return h && h.shown ? Math.round((this.count * h.total) / h.shown) : 0;
	}

	clear() {
		this.#run++;
		if (this.looking && session.job.task === 'find' && session.busy) session.cancel(true);
		this.kind = null;
		this.looking = this.taking = false;
		this.count = 0;
		this.outlines = [];
		this.range = [0, 1];
		this.#marks = this.#found = null;
		view.viewer?.setMarks(null);
		if (tools.tool === 'area') tools.use('none');
	}

	#begin(kind: CleanupT) {
		if (this.kind === kind) return;
		this.clear();
		this.kind = kind;
		view.showPoints();
	}

	#marked() {
		this.#marks ??= new Uint8Array(view.viewer?.pointCount ?? 0);
		return this.#marks;
	}

	#show(count: number) {
		this.count = count;
		view.viewer?.setMarks(count ? this.#marks : null);
	}

	// Strays or ghosts: found by the server, in all of the map's points.
	async find(what: 'strays' | 'ghosts') {
		if (this.kind === what) return this.clear();
		if (this.busy || !tools.canEdit || (what === 'ghosts' && !view.route)) return;
		tools.use('none');
		this.#begin(what);
		const run = this.#run;
		this.looking = true;
		const done = await session.runStep('find', { what });
		if (run !== this.#run) return;
		this.looking = false;
		if (!done) return this.clear();
		try {
			const found = new Uint8Array(await apiBuffer(`jobs/${session.jobId}/found.bin`));
			if (run !== this.#run) return;
			this.#found = found;
		} catch (err) {
			this.clear();
			session.setFinishError("Couldn't show what was found", message(err));
			return;
		}
		if (!this.#found.some((v) => v > 0)) {
			this.clear();
			return tools.say(`No ${what}`);
		}
		this.setAmount(AMOUNTS[what].start);
	}

	// As drop sends it.
	get #level() {
		return this.kind === 'strays'
			? STRENGTHS[this.amount]
			: Math.round(SUREST - this.amount * (SUREST - LEAST_SURE));
	}

	setAmount(amount: number) {
		const found = this.#found;
		if (!found) return;
		this.amount = amount;
		const marks = this.#marked();
		const level = this.#level;
		let count = 0;
		for (let i = 0; i < marks.length; i++) {
			marks[i] = Number(typeof level === 'number' ? found[i] >= level : (found[i] >> amount) & 1);
			count += marks[i];
		}
		this.#show(count);
	}

	// Drawing round an area, or (the button again) done with it.
	area() {
		if (tools.tool === 'area') return this.clear();
		if (this.busy || !tools.canEdit) return;
		this.#begin('area');
		tools.use('area');
	}

	draw(line: [number, number][], taking: boolean) {
		this.#outline(view.viewer?.outline(taking ? 'take' : 'add', line));
	}

	invert() {
		this.#outline(view.viewer?.outline('invert'));
	}

	#outline(outline: OutlineT | null | undefined) {
		if (!outline || this.kind !== 'area' || this.busy) return;
		this.outlines = [...this.outlines, outline];
		this.#choose([outline]);
	}

	#choose(outlines: OutlineT[]) {
		const points = view.viewer?.shownPoints;
		if (!points) return;
		let count = 0;
		for (const o of outlines) count = choose(this.#marked(), points.pos, points.intensity, o);
		this.#show(count);
	}

	// One end of the timeline, moved in to a share of it.
	trim(end: 0 | 1, share: number) {
		if (this.busy) return;
		this.#begin('cut');
		const [from, to] = this.range;
		this.range = end
			? [from, Math.min(1, Math.max(from + SHORTEST, share))]
			: [Math.max(0, Math.min(to - SHORTEST, share)), to];
		if (this.range[0] === 0 && this.range[1] === 1) return this.clear();
		const marks = this.#marked();
		const [first, last] = this.range.map((s) => view.pointsBy(s));
		marks.fill(1, 0, first).fill(0, first, last).fill(1, last);
		this.#show(marks.length - Math.max(0, last - first));
	}

	async delete() {
		if (!this.kind || !this.count || this.looking || this.busy) return;
		tools.use('none');
		if (this.kind === 'area') await session.runStep('area', { outlines: this.outlines });
		else if (this.kind === 'cut') {
			const [from, to] = this.range;
			await session.runStep('cut', { from: from > 0 ? from : null, to: to < 1 ? to : null });
		} else await session.runStep('drop', { level: this.#level });
		// Done, the new points clear this (onNewPoints); failed or cancelled, it can be tried again.
	}

	// The last outline, else what's marked, else the last step done.
	undo() {
		if (this.busy) return;
		if (this.kind === 'area' && this.outlines.length) {
			const left = this.outlines.slice(0, -1);
			this.outlines = left;
			this.#marks = null;
			if (left.length) this.#choose(left);
			else this.#show(0);
		} else if (this.kind) this.clear();
		else if (tools.canEdit && session.undoable) session.undo();
	}

	// Esc: what's marked first, then the tool. Whether there was anything to leave.
	escape() {
		if (!this.kind) return false;
		if (this.busy && !this.looking) return true; // it's being deleted
		if (this.kind === 'area' && this.count) {
			this.outlines = [];
			this.#marks = null;
			this.#show(0);
			return true;
		}
		this.clear();
		return true;
	}
}

export const cleanup = new Cleanup();
