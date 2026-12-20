// The website on a phone: the map fills the screen and the panel is a sheet at the bottom. Phones
// only browse the online library, so nothing on them changes scans: editing is the computer's.
// The editor is never laid out this way.
import { MediaQuery } from 'svelte/reactivity';
import { EDITOR } from '#lib/mode.ts';

// Portrait phones, and phones on their side (short and touch).
const small = new MediaQuery('(max-width: 720px), (pointer: coarse) and (max-height: 500px)');

class Phone {
	get on() {
		return !EDITOR && small.current;
	}

	sheetOpen = $state(false);

	// Out of the way of the map: for a tool's taps, or to see where the camera went.
	fold() {
		this.sheetOpen = false;
	}
}

export const phone = new Phone();
