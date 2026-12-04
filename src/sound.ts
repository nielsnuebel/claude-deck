// Systemtöne, wenn eine Claude-Session Aufmerksamkeit braucht (wartet / ist fertig).
// An/Aus und die Tonwahl liegen in den globalen Plugin-Einstellungen – gleich für alle Ton-Tasten.

import { execFile } from "node:child_process";
import fs from "node:fs";

import type { Session, SessionState } from "./state";

/** macOS-Systemtöne aus /System/Library/Sounds (nur diese Namen werden abgespielt). */
export const SOUNDS = ["Basso", "Blow", "Bottle", "Frog", "Funk", "Glass", "Hero", "Morse", "Ping", "Pop", "Purr", "Sosumi", "Submarine", "Tink"];
export const SOUND_OFF = "off";
export const DEFAULT_SOUNDS = { waiting: "Glass", done: "Tink" };

export type SoundSettings = {
	soundOn?: boolean;
	soundWaiting?: string;
	soundDone?: string;
};

export type SoundEvent = "waiting" | "done";

let settings: SoundSettings = {};
let loaded = false;

export const soundSettings = (): SoundSettings => settings;
export const soundSettingsLoaded = (): boolean => loaded;

export function applySoundSettings(s: SoundSettings): void {
	settings = { ...s };
	loaded = true;
}

export const soundFor = (ev: SoundEvent): string =>
	(ev === "waiting" ? settings.soundWaiting : settings.soundDone) ?? DEFAULT_SOUNDS[ev];

const soundPath = (name: string): string | null => (SOUNDS.includes(name) ? `/System/Library/Sounds/${name}.aiff` : null);

export let lastSound: { at: number; event: SoundEvent | "test" } = { at: 0, event: "test" };

/** Spielt einen Systemton ab (non-blocking). */
export function playSound(name: string, event: SoundEvent | "test" = "test"): boolean {
	const p = soundPath(name);
	if (!p || !fs.existsSync(p)) return false;
	execFile("afplay", [p], { timeout: 10_000 }, () => {});
	lastSound = { at: Date.now(), event };
	return true;
}

const prev = new Map<string, SessionState>();
let seeded = false;
let lastPlayAt = 0;
const MIN_GAP_MS = 1500;

/**
 * Vergleicht den Status jeder Session mit dem letzten Durchlauf:
 * „wartet“ hat Vorrang vor „fertig“ (arbeitet → bereit). Beim ersten Durchlauf (Plugin-Start) bleibt es still.
 * `watched` = Nutzer sieht die Session gerade (iTerm vorne, ihr Tab aktiv) → kein Ton.
 */
export function detectSoundEvent(sessions: Session[], watched: (s: Session) => boolean): SoundEvent | null {
	let event: SoundEvent | null = null;
	for (const s of sessions) {
		const before = prev.get(s.id);
		prev.set(s.id, s.state);
		if (!seeded || before === undefined || before === s.state || watched(s)) continue;
		if (s.state === "waiting") event = "waiting";
		else if (s.state === "idle" && before === "working" && event === null) event = "done";
	}
	const ids = new Set(sessions.map((s) => s.id));
	for (const id of prev.keys()) if (!ids.has(id)) prev.delete(id);
	seeded = true;
	return event;
}

/** Spielt höchstens einen Ton pro Durchlauf – nur wenn der Ton an ist. */
export function checkSounds(sessions: Session[], watched: (s: Session) => boolean): SoundEvent | null {
	const event = detectSoundEvent(sessions, watched);
	if (!event || !settings.soundOn || Date.now() - lastPlayAt < MIN_GAP_MS) return null;
	const name = soundFor(event);
	if (name === SOUND_OFF) return null;
	lastPlayAt = Date.now();
	return playSound(name, event) ? event : null;
}
