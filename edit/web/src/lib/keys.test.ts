import { expect, test } from 'bun:test';
import { BINDINGS, KEYS } from './keys.ts';

// As the ? list shows them, where that isn't the key itself.
const SHOWN: Record<string, string> = { ' ': 'space', delete: 'del', escape: 'esc' };

test('each key does what the list of keys and the tooltips say it does', () => {
	for (const [key, id] of Object.entries(BINDINGS))
		expect(KEYS[id].keys.toLowerCase()).toBe(SHOWN[key] ?? key);
});
