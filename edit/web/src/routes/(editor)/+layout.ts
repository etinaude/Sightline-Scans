import { error } from '@sveltejs/kit';
import { EDITOR } from '#lib/mode.ts';

export function load() {
	if (!EDITOR)
		error(404, 'That page is part of the editor, which runs on the computer with the scans.');
}
