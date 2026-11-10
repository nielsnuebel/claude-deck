// Liest Zustände aus dem sichtbaren Ende eines Claude-Code-Tabs: Berechtigungsmodus (Fußzeile) und Eingabezeile.

export type PermissionMode = "default" | "acceptEdits" | "plan" | "auto" | "bypassPermissions";

export const MODE_LABELS: Record<PermissionMode, string> = {
	default: "Normal",
	acceptEdits: "Edits",
	plan: "Plan",
	auto: "Auto",
	bypassPermissions: "Bypass",
};

/** Modi, die Claude Dauerfreigaben geben → nur per langem Druck. */
export const RISKY_MODES: PermissionMode[] = ["auto", "bypassPermissions"];

/** Normalisiert Werte aus Hooks/Statusline (z. B. "acceptEdits", "plan", "bypassPermissions"). */
export function normalizeMode(v?: string | null): PermissionMode | null {
	if (!v) return null;
	const s = v.toLowerCase().replace(/[\s_-]/g, "");
	if (s.startsWith("accept")) return "acceptEdits";
	if (s.startsWith("plan")) return "plan";
	if (s.startsWith("bypass") || s === "dangerouslyskippermissions") return "bypassPermissions";
	if (s.startsWith("auto")) return "auto";
	if (s === "default" || s === "normal") return "default";
	return null;
}

/**
 * Modus aus der Fußzeile, z. B. „⏸ plan mode on (shift+tab to cycle)“ oder „⏵⏵ accept edits on“.
 * Ohne Anzeige ⇒ default. Gibt null zurück, wenn der Text nicht wie ein Claude-Code-Tab aussieht.
 */
export function detectMode(tail: string): PermissionMode | null {
	const t = tail.toLowerCase();
	const m = /(plan mode|accept edits|auto[- ]?accept edits|auto mode|bypass(?:ing)? permissions)\s+on/.exec(t);
	if (m) {
		const k = m[1];
		if (k.startsWith("plan")) return "plan";
		if (k.startsWith("auto mode")) return "auto";
		if (k.includes("accept")) return "acceptEdits";
		if (k.startsWith("bypass")) return "bypassPermissions";
	}
	// Ohne Modus-Anzeige: nur „default“, wenn der Tab erkennbar Claude Code ist.
	return /shift\+tab|for shortcuts|esc to interrupt|\? for/.test(t) ? "default" : null;
}

/**
 * Inhalt der Eingabezeile („> …“, ggf. in einem Rahmen). `null` = keine Eingabezeile gefunden.
 * Ein Platzhaltertext zählt als Inhalt – im Zweifel lieber nicht tippen.
 */
export function promptInput(tail: string): string | null {
	const lines = tail.replace(/\r/g, "").split("\n");
	for (let i = lines.length - 1; i >= 0; i--) {
		const m = /^\s*[│|]?\s*>(?:\s(.*?))?\s*[│|]?\s*$/u.exec(lines[i]);
		if (m) return (m[1] ?? "").trim();
	}
	return null;
}
