// Effort-Stufe je Claude-Session. Claude Code meldet sie nicht in der Statusline – deshalb:
// 1. was über das Deck gesetzt wurde (persistiert unter ~/.claude-deck/effort/<session>.json),
// 2. Hinweise im Terminal („effort set to high“, „· high effort“ im Kopf),
// 3. ein Feld aus der Statusline, falls künftige Versionen es liefern.
import fs from "node:fs";
import path from "node:path";

import { DECK_DIR } from "./state";

export const EFFORT_LEVELS = ["low", "medium", "high", "xhigh", "max", "auto"] as const;
export type EffortLevel = (typeof EFFORT_LEVELS)[number];

const DIR = path.join(DECK_DIR, "effort");
const cache = new Map<string, EffortLevel>();

export function isEffort(v: unknown): v is EffortLevel {
	return typeof v === "string" && (EFFORT_LEVELS as readonly string[]).includes(v.toLowerCase());
}

export function rememberEffort(sessionId: string, level: EffortLevel): void {
	cache.set(sessionId, level);
	try {
		fs.mkdirSync(DIR, { recursive: true });
		fs.writeFileSync(path.join(DIR, `${sessionId.replace(/[^A-Za-z0-9._-]/g, "")}.json`), JSON.stringify({ level, at: Date.now() }));
	} catch {
		/* best effort */
	}
}

export function storedEffort(sessionId: string): EffortLevel | null {
	if (cache.has(sessionId)) return cache.get(sessionId)!;
	try {
		const v = JSON.parse(fs.readFileSync(path.join(DIR, `${sessionId.replace(/[^A-Za-z0-9._-]/g, "")}.json`), "utf8"));
		if (isEffort(v.level)) {
			cache.set(sessionId, v.level);
			return v.level;
		}
	} catch {
		/* none */
	}
	return null;
}

/** Hinweis aus dem sichtbaren Terminal (letzte Bestätigung oder Kopfzeile). */
export function effortFromScreen(tail: string): EffortLevel | null {
	const t = tail.toLowerCase();
	const set = [...t.matchAll(/effort(?: level)?\s*(?:set to|changed to|→|->|:)\s*(low|medium|high|xhigh|max|auto)\b/g)].pop();
	if (set) return set[1] as EffortLevel;
	const head = [...t.matchAll(/\b(low|medium|high|xhigh|max)\s+effort\b/g)].pop();
	return head ? (head[1] as EffortLevel) : null;
}
