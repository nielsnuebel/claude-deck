import fs from "node:fs";
import os from "node:os";
import path from "node:path";

export const DECK_DIR = process.env.CLAUDE_DECK_DIR || path.join(os.homedir(), ".claude-deck");
const SESS = path.join(DECK_DIR, "sessions");

export type SessionState = "idle" | "working" | "waiting";

export interface Session {
	id: string;
	state: SessionState;
	since: number;
	started: number;
	updated: number;
	cwd?: string;
	project: string;
	iterm?: string; // ITERM_SESSION_ID, e.g. "w0t2p0:UUID"
	itermUuid?: string;
	term?: string;
	pid?: number | null;
	ctx?: number | null;
	model?: string | null;
	modelId?: string | null;
	effort?: string | null;
	mode?: string | null; // permission_mode aus Hooks/Statusline: default | acceptEdits | plan | auto | bypassPermissions …
	cost?: number | null;
}

export interface Window {
	used_percentage: number;
	resets_at?: number | string;
}

export interface Usage {
	five_hour?: Window;
	seven_day?: Window;
	updated: number;
}

const STALE_NO_PID_MS = 12 * 60 * 60 * 1000;

function readJson<T>(file: string): T | null {
	try {
		return JSON.parse(fs.readFileSync(file, "utf8")) as T;
	} catch {
		return null;
	}
}

/** Von zwei Quellen die zuletzt aktualisierte (mit Modus-Angabe). */
function newer(a: Partial<Session> | null, b: Partial<Session> | null): Partial<Session> | null {
	const ua = a?.mode ? (a.updated ?? 0) : -1;
	const ub = b?.mode ? (b.updated ?? 0) : -1;
	if (ua < 0 && ub < 0) return null;
	return ua >= ub ? a : b;
}

function alive(pid: number): boolean {
	try {
		process.kill(pid, 0);
		return true;
	} catch (e) {
		return (e as NodeJS.ErrnoException).code === "EPERM";
	}
}

function remove(id: string): void {
	for (const f of [`${id}.json`, `${id}.sl.json`]) {
		try {
			fs.unlinkSync(path.join(SESS, f));
		} catch {
			/* already gone */
		}
	}
}

export function loadSessions(now = Date.now()): Session[] {
	let files: string[];
	try {
		files = fs.readdirSync(SESS);
	} catch {
		return [];
	}

	const ids = new Set(files.filter((f) => f.endsWith(".json")).map((f) => f.replace(/(\.sl)?\.json$/, "")));
	const out: Session[] = [];

	for (const id of ids) {
		const base = readJson<Partial<Session>>(path.join(SESS, `${id}.json`));
		const sl = readJson<Partial<Session>>(path.join(SESS, `${id}.sl.json`));

		if (!base) {
			// statusline file without hook file (session from before install, or ended) – clean up old ones
			if (sl && now - (sl.updated ?? 0) > STALE_NO_PID_MS) remove(id);
			continue;
		}

		const dead = base.pid ? !alive(base.pid) : now - (base.updated ?? 0) > STALE_NO_PID_MS;
		if (dead) {
			remove(id);
			continue;
		}

		const cwd = base.cwd ?? sl?.cwd ?? undefined;
		out.push({
			id,
			state: (base.state as SessionState) ?? "idle",
			since: base.since ?? base.updated ?? now,
			started: base.started ?? base.updated ?? now,
			updated: base.updated ?? now,
			cwd,
			project: cwd ? path.basename(cwd) : "claude",
			iterm: base.iterm,
			itermUuid: base.iterm?.split(":").pop(),
			term: base.term,
			pid: base.pid,
			ctx: sl?.ctx ?? null,
			model: sl?.model ?? null,
			modelId: sl?.modelId ?? null,
			effort: sl?.effort ?? null,
			mode: newer(base, sl)?.mode ?? base.mode ?? sl?.mode ?? null,
			cost: sl?.cost ?? null,
		});
	}
	return out;
}

export function loadUsage(): Usage | null {
	return readJson<Usage>(path.join(DECK_DIR, "usage.json"));
}

export function resetMs(w?: Window): number | null {
	if (!w?.resets_at) return null;
	const v = w.resets_at;
	const ms = typeof v === "number" ? (v < 1e12 ? v * 1000 : v) : Date.parse(v);
	return Number.isFinite(ms) ? ms : null;
}
