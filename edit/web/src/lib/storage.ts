// What this browser remembers for the app. Storage may be blocked (site data off, some private
// windows) or full: then nothing is remembered, and nothing fails.

// Per map (`scope`: a job, or a saved scan), for this tab only: as JSON under
// cave-mapping:<scope>:<what>. No scope, no memory.
export function load<T>(scope: string, what: string): T | null {
	try {
		return scope
			? JSON.parse(sessionStorage.getItem(`cave-mapping:${scope}:${what}`) ?? 'null')
			: null;
	} catch {
		return null;
	}
}

export function save(scope: string, what: string, value: unknown) {
	try {
		if (scope) sessionStorage.setItem(`cave-mapping:${scope}:${what}`, JSON.stringify(value));
	} catch {
		// Not remembered.
	}
}

// Kept across visits (localStorage), as text; null removes it.
export function stored(key: string) {
	try {
		return localStorage.getItem(key);
	} catch {
		return null;
	}
}

export function store(key: string, value: string | null) {
	try {
		if (value === null) localStorage.removeItem(key);
		else localStorage.setItem(key, value);
	} catch {
		// Not remembered.
	}
}
