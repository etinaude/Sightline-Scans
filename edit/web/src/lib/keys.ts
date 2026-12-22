// The keyboard shortcuts: one table drives the key handling, the ? list and the tooltips, so
// they can't drift apart.

export const KEYS = {
	help: { keys: '?', what: 'Show the keys' },
	panel: { keys: 'H', what: 'Hide or show the panel' },
	reset: { keys: 'R', what: 'Reset the view' },
	fly: { keys: 'F', what: 'Fly through' },
	play: { keys: 'Space', what: 'Play or pause the scan' },
	ride: { keys: 'V', what: 'Scanner’s view: ride along as it scanned' },
	'3d': { keys: '3', what: '3D view' },
	plan: { keys: 'P', what: 'Plan: from above' },
	elevation: { keys: 'E', what: 'Elevation: from the side' },
	measure: { keys: 'M', what: 'Measure' },
	section: { keys: 'X', what: 'Vertical cross-section' },
	marker: { keys: 'K', what: 'Add a marker' },
	level: { keys: 'L', what: 'Level from 3 floor points' },
	ghosts: { keys: 'G', what: 'Find ghosts' },
	area: { keys: 'A', what: 'Draw round an area to delete' },
	delete: { keys: 'Del', what: 'Delete what’s red' },
	undo: { keys: 'Ctrl Z', what: 'Undo' },
	step: { keys: '[ ]', what: 'Move the cross-section, or the height slice' },
	finish: { keys: 'Enter', what: 'Finish the measurement' },
	back: { keys: 'Backspace', what: 'Take back the last point' },
	escape: { keys: 'Esc', what: 'Leave the tool, or close this list' }
} as const;

export type KeyIdT = keyof typeof KEYS;

// Pressed key (lower case) -> action.
export const BINDINGS: Record<string, KeyIdT> = {
	'?': 'help',
	h: 'panel',
	r: 'reset',
	f: 'fly',
	' ': 'play',
	v: 'ride',
	'3': '3d',
	p: 'plan',
	e: 'elevation',
	m: 'measure',
	x: 'section',
	k: 'marker',
	l: 'level',
	g: 'ghosts',
	a: 'area',
	delete: 'delete',
	enter: 'finish',
	backspace: 'back',
	escape: 'escape'
};

// "Measure (M)": what a control does, with its key.
export const tip = (id: KeyIdT, what: string = KEYS[id].what) => `${what} (${KEYS[id].keys})`;

// Typing in a field must never trigger a shortcut. Sliders, tick boxes and file pickers, which keep
// the focus once used, aren't typed in.
export const typing = (e: KeyboardEvent) =>
	!!(e.target as Element | null)?.closest?.(
		'input:not([type="range"], [type="checkbox"], [type="file"]), textarea, select, [contenteditable]'
	);
