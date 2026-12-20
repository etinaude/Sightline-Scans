// The app's font (variables.scss $sans), for text drawn on a canvas. A canvas draws with what's
// loaded already, so `ready` waits for the weight that's wanted first.
export const SANS = "'Geist Variable', system-ui, sans-serif";

export const ready = (weight: number) =>
	document.fonts.load(`${weight} 16px ${SANS}`).catch(() => []);
