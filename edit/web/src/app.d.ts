declare global {
	namespace App {}

	// Set by vite.config.ts for src/lib/mode.ts.
	const __EDITOR__: boolean;
	const __EMULATORS__: boolean;
}

export {};
