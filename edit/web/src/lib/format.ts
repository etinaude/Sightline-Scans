// Sizes, counts and times as the pages show them.

export function fmtSize(n: number) {
	if (n >= 1e9) return `${(n / 1e9).toFixed(1)} GB`;
	if (n >= 1e6) return `${(n / 1e6).toFixed(1)} MB`;
	return `${Math.max(1, Math.round(n / 1e3))} kB`;
}

// "11 s", "33 min".
export const fmtDuration = (s: number) =>
	s < 120 ? `${Math.round(s)} s` : `${Math.round(s / 60)} min`;

// "13,131", "1.8 M".
export const countText = (n: number) =>
	n >= 1e6 ? `${(n / 1e6).toFixed(1)} M` : n.toLocaleString();

// "1.2 M points", "48,000 points".
export const pointsText = (n: number) => `${countText(n)} points`;

// "3 photos", or `one` for one ("a photo").
export const plural = (n: number, word: string, one = `1 ${word}`) =>
	n === 1 ? one : `${n} ${word}s`;

// "Walls: 1,200 triangles, 5 cm detail".
export const wallsText = (w: { triangles: number; spacing_m: number }) =>
	`Walls: ${w.triangles.toLocaleString()} triangles, ${Math.round(w.spacing_m * 100)} cm detail`;

const two = (n: number) => String(n).padStart(2, '0');

// "2026-12-05 14:03", in this computer's time zone.
export const localTime = (d: Date) =>
	`${d.getFullYear()}-${two(d.getMonth() + 1)}-${two(d.getDate())} ` +
	`${two(d.getHours())}:${two(d.getMinutes())}`;

// An ISO-style time ("2026-12-05T14:03:12…") to the minute: "2026-12-05 14:03".
export const savedText = (iso: string) => iso.replace('T', ' ').slice(0, 16);

// When a published scan was saved (its savedAt is local time, as written), else when it was
// published.
export function savedDate(s: { savedAt: string | null; createdAt: Date | null }): Date | null {
	const saved = s.savedAt ? new Date(s.savedAt.replace(' ', 'T')) : null;
	return saved && !isNaN(saved.getTime()) ? saved : s.createdAt;
}

export function defaultName() {
	const d = new Date();
	return (
		`final_${d.getFullYear()}${two(d.getMonth() + 1)}${two(d.getDate())}_` +
		`${two(d.getHours())}${two(d.getMinutes())}${two(d.getSeconds())}`
	);
}
