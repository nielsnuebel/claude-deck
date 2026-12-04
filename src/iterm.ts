import { execFile } from "node:child_process";

export interface TabPos {
	win: number; // iTerm window id (stable creation order, unlike z-order)
	tab: number; // 1-based tab index in that window
	pane: number;
	name: string;
}

// iTerm's AppleScript term "unique ID" is uniqueID() in JXA (not uniqueId). Fall back to id() to be safe.
const HELPERS = `
const sid = (s) => { try { return String(s.uniqueID()); } catch (e) { try { return String(s.id()); } catch (e2) { return ""; } } };
const wid = (w, i) => { try { return Number(w.id()); } catch (e) { return i + 1; } };
`;

const LIST_JXA = `${HELPERS}
const app = Application("iTerm2");
if (!app.running()) { "[]"; } else {
  const out = [];
  app.windows().forEach((w, wi) => {
    const id = wid(w, wi);
    w.tabs().forEach((t, ti) => {
      t.sessions().forEach((s, si) => out.push([id, ti + 1, si + 1, sid(s), String(s.name())]));
    });
  });
  JSON.stringify(out);
}`;

const focusJxa = (uuid: string): string => `${HELPERS}
const app = Application("iTerm2");
let hit = "missing";
if (app.running()) {
  outer: for (const w of app.windows()) {
    for (const t of w.tabs()) {
      for (const s of t.sessions()) {
        if (sid(s) === ${JSON.stringify(uuid)}) {
          app.activate();
          w.select(); t.select(); s.select();
          hit = "ok";
          break outer;
        }
      }
    }
  }
}
hit;`;

const findSession = (uuid: string, body: string): string => `${HELPERS}
const app = Application("iTerm2");
let out = "missing";
if (app.running()) {
  outer: for (const w of app.windows()) {
    for (const t of w.tabs()) {
      for (const s of t.sessions()) {
        if (sid(s) === ${JSON.stringify(uuid)}) { ${body}; break outer; }
      }
    }
  }
}
out;`;

/** Letzte Zeilen des sichtbaren Inhalts einer iTerm-Session (für die Menü-Erkennung). */
export async function readSessionTail(uuid: string, lines = 60): Promise<string | null> {
	try {
		const r = await jxa(findSession(uuid, `out = "OK\\n" + String(s.contents()).split("\\n").slice(-${lines}).join("\\n")`), 4000);
		return r.startsWith("OK") ? r.slice(3) : null;
	} catch {
		return null;
	}
}

/** Tippt Text in eine iTerm-Session, ohne Enter. */
export interface FocusedTab {
	uuid: string;
	tail: string;
	front: boolean; // iTerm ist die vorderste App
	at: number;
}

const FOCUS_JXA = `${HELPERS}
const app = Application("iTerm2");
let out = "null";
if (app.running()) {
  try {
    const s = app.currentWindow().currentSession();
    let front = false;
    try { front = app.frontmost(); } catch (e) {}
    out = JSON.stringify({ uuid: sid(s), front, tail: String(s.contents()).split("\\n").slice(-14).join("\\n") });
  } catch (e) { out = "null"; }
}
out;`;

let focusCache: FocusedTab | null = null;
let focusInflight = false;
let focusLast = 0;

/** Vorderster iTerm-Tab (UUID + letzte Zeilen), im Hintergrund jede Sekunde aktualisiert. */
export function focusedTab(): FocusedTab | null {
	if (!focusInflight && Date.now() - focusLast > 1000) {
		focusInflight = true;
		focusLast = Date.now();
		jxa(FOCUS_JXA)
			.then((s) => {
				const v = JSON.parse(s || "null") as { uuid: string; tail: string; front?: boolean } | null;
				focusCache = v?.uuid ? { ...v, front: v.front === true, at: Date.now() } : null;
			})
			.catch(() => {})
			.finally(() => {
				focusInflight = false;
			});
	}
	return focusCache;
}

/** Sofort neu lesen (nach einer Aktion). */
export function refreshFocusedTab(): void {
	focusLast = 0;
}

export const KEY_SHIFT_TAB = "\u001b[Z";

export let lastTypeError = "";

/** Schickt Tasten einzeln (mit kurzer Pause), damit die TUI jede als eigenen Tastendruck erkennt. */
export async function sendKeys(uuid: string, keys: string[], gapMs = 70): Promise<boolean> {
	if (keys.length === 0) return true;
	try {
		const r = await jxa(
			findSession(uuid, `for (const k of ${JSON.stringify(keys)}) { s.write({ text: k, newline: false }); delay(${gapMs / 1000}); } out = "ok"`),
			5000,
		);
		lastTypeError = r === "ok" ? "" : `result: ${r}`;
		return r === "ok";
	} catch (e) {
		lastTypeError = (e as Error).message;
		return false;
	}
}

export const KEY_UP = "\u001b[A";
export const KEY_DOWN = "\u001b[B";
export const KEY_ENTER = "\r";

export async function typeIntoSession(uuid: string, text: string): Promise<boolean> {
	try {
		const r = await jxa(findSession(uuid, `s.write({ text: ${JSON.stringify(text)}, newline: false }); out = "ok"`));
		lastTypeError = r === "ok" ? "" : `result: ${r}`;
		return r === "ok";
	} catch (e) {
		lastTypeError = (e as Error).message;
		return false;
	}
}

function jxa(script: string, timeout = 3000): Promise<string> {
	return new Promise((resolve, reject) => {
		execFile("osascript", ["-l", "JavaScript", "-e", script], { timeout }, (err, stdout, stderr) => {
			if (err) reject(new Error(`${err.message.split("\n").pop()} ${stderr}`.trim()));
			else resolve(stdout.trim());
		});
	});
}

let cache = new Map<string, TabPos>();
let inflight = false;
let last = 0;

/** Refreshes the iTerm tab map in the background; returns the last known map immediately. */
export function tabPositions(): Map<string, TabPos> {
	if (!inflight && Date.now() - last > 2500) {
		inflight = true;
		last = Date.now();
		jxa(LIST_JXA)
			.then((s) => {
				const rows = JSON.parse(s || "[]") as [number, number, number, string, string][];
				cache = new Map(rows.map(([win, tab, pane, uuid, name]) => [uuid, { win, tab, pane, name }]));
			})
			.catch(() => {
				/* iTerm not installed / automation not allowed yet */
			})
			.finally(() => {
				inflight = false;
			});
	}
	return cache;
}

const TERM_APPS: Record<string, string> = {
	"iTerm.app": "iTerm",
	Apple_Terminal: "Terminal",
	vscode: "Visual Studio Code",
	WarpTerminal: "Warp",
	ghostty: "Ghostty",
	WezTerm: "WezTerm",
};

export interface FocusResult {
	ok: boolean;
	detail: string;
}

const openApp = (app: string): Promise<boolean> =>
	new Promise((resolve) => execFile("open", ["-a", app], (err) => resolve(!err)));

/** Brings the session's tab to front. Falls back to just activating the terminal app. */
export async function focusSession(itermUuid?: string, term?: string): Promise<FocusResult> {
	if (itermUuid) {
		try {
			const r = await jxa(focusJxa(itermUuid));
			if (r === "ok") return { ok: true, detail: "ok" };
			await openApp("iTerm");
			return { ok: false, detail: `iTerm session ${itermUuid} not found` };
		} catch (e) {
			await openApp("iTerm");
			return { ok: false, detail: `osascript failed: ${(e as Error).message}` };
		}
	}
	const app = term ? TERM_APPS[term] : undefined;
	if (!app) return { ok: false, detail: `no ITERM_SESSION_ID and unknown TERM_PROGRAM "${term ?? ""}"` };
	return { ok: await openApp(app), detail: `open -a ${app}` };
}
