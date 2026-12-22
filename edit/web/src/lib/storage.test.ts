import { afterEach, expect, test } from 'bun:test';
import { load, save, store, stored } from './storage.ts';

const g = globalThis as Record<string, unknown>;
afterEach(() => {
	delete g.sessionStorage;
	delete g.localStorage;
});

function memory() {
	const m = new Map<string, string>();
	return {
		m,
		getItem: (k: string) => m.get(k) ?? null,
		setItem: (k: string, v: string) => void m.set(k, v),
		removeItem: (k: string) => void m.delete(k)
	};
}

const refusing = {
	getItem() {
		throw new Error('SecurityError');
	},
	setItem() {
		throw new Error('QuotaExceededError');
	},
	removeItem() {
		throw new Error('SecurityError');
	}
};

test('per map for the tab, as JSON under its key; none without a map', () => {
	const s = memory();
	g.sessionStorage = s;
	save('job:7', 'level', { up: [0, 0, 1] });
	expect(s.m.get('cave-mapping:job:7:level')).toBe('{"up":[0,0,1]}');
	expect(load('job:7', 'level')).toEqual({ up: [0, 0, 1] });
	expect(load('job:8', 'level')).toBeNull();
	save('', 'level', 1);
	expect(load('', 'level')).toBeNull();
	expect(s.m.size).toBe(1);
});

test('across visits, as text; null removes it', () => {
	const l = memory();
	g.localStorage = l;
	store('cave-scans:owner', 'uid1');
	expect(stored('cave-scans:owner')).toBe('uid1');
	store('cave-scans:owner', null);
	expect(stored('cave-scans:owner')).toBeNull();
});

test('storage blocked or full: nothing remembered, nothing thrown', () => {
	g.sessionStorage = refusing;
	g.localStorage = refusing;
	expect(() => save('job:7', 'level', 1)).not.toThrow();
	expect(load('job:7', 'level')).toBeNull();
	expect(() => store('k', 'v')).not.toThrow();
	expect(stored('k')).toBeNull();
});
