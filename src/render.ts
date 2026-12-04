import type { Session, SessionState, Window as UsageWindow } from "./state";
import { resetMs } from "./state";

const FONT = `font-family="-apple-system, 'SF Pro Display', 'Helvetica Neue', Helvetica, Arial, sans-serif"`;

export const COLORS: Record<SessionState, { bg: string; alt: string; fg: string; label: string }> = {
	idle: { bg: "#15803d", alt: "#15803d", fg: "#ffffff", label: "BEREIT" },
	working: { bg: "#1d4ed8", alt: "#1d4ed8", fg: "#ffffff", label: "ARBEITET" },
	waiting: { bg: "#f59e0b", alt: "#7c2d12", fg: "#1c1917", label: "WARTET" },
};

const esc = (s: string): string =>
	s.replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&apos;" })[c]!);

export const toDataUrl = (svg: string): string => `data:image/svg+xml;charset=utf8,${encodeURIComponent(svg)}`;

function svg(body: string, bg: string): string {
	return `<svg xmlns="http://www.w3.org/2000/svg" width="144" height="144" viewBox="0 0 144 144"><rect width="144" height="144" rx="0" fill="${bg}"/>${body}</svg>`;
}

export function fmtDuration(ms: number): string {
	const s = Math.max(0, Math.floor(ms / 1000));
	if (s < 60) return `${s}s`;
	const m = Math.floor(s / 60);
	if (m < 60) return `${m}:${String(s % 60).padStart(2, "0")}`;
	const h = Math.floor(m / 60);
	if (h < 48) return `${h}h${String(m % 60).padStart(2, "0")}`;
	return `${Math.floor(h / 24)}d`;
}

/** Splits a project name into max. 2 lines of ~9 chars, preferring separators. */
export function wrapName(name: string, max = 9): string[] {
	if (name.length <= max) return [name];
	const parts = name.split(/(?<=[-_. ])/);
	let a = "";
	let i = 0;
	while (i < parts.length && (a + parts[i]).length <= max) a += parts[i++];
	if (!a) {
		a = name.slice(0, max);
		i = -1;
	}
	let b = i === -1 ? name.slice(max) : parts.slice(i).join("");
	if (b.length > max) b = b.slice(0, max - 1) + "…";
	return [a.replace(/[-_. ]$/, ""), b];
}

export function renderSession(s: Session, opts: { blink: boolean; now: number; tabLabel?: string }): string {
	const c = COLORS[s.state];
	const bg = s.state === "waiting" && opts.blink ? c.alt : c.bg;
	const fg = s.state === "waiting" && opts.blink ? "#ffffff" : c.fg;
	const lines = wrapName(s.project);
	const nameSize = lines.length === 1 ? (s.project.length > 7 ? 24 : 28) : 22;
	const nameY = lines.length === 1 ? [78] : [66, 92];

	const name = lines
		.map((l, i) => `<text x="72" y="${nameY[i]}" text-anchor="middle" font-size="${nameSize}" font-weight="700" fill="${fg}" ${FONT}>${esc(l)}</text>`)
		.join("");

	const head =
		`<text x="10" y="26" font-size="17" font-weight="700" fill="${fg}" opacity=".9" ${FONT}>${c.label}</text>` +
		(opts.tabLabel
			? `<text x="134" y="26" text-anchor="end" font-size="17" font-weight="600" fill="${fg}" opacity=".75" ${FONT}>${esc(opts.tabLabel)}</text>`
			: "");

	const elapsed = `<text x="72" y="121" text-anchor="middle" font-size="18" font-weight="600" fill="${fg}" opacity=".85" ${FONT}>${fmtDuration(opts.now - s.since)}</text>`;

	let bar = "";
	if (typeof s.ctx === "number") {
		const w = Math.round((Math.min(100, Math.max(0, s.ctx)) / 100) * 124);
		const barColor = s.ctx >= 80 ? "#ef4444" : fg;
		bar = `<rect x="10" y="130" width="124" height="6" rx="3" fill="${fg}" opacity=".25"/><rect x="10" y="130" width="${w}" height="6" rx="3" fill="${barColor}" opacity=".9"/>`;
	}

	return svg(head + name + elapsed + bar, bg);
}

export function renderEmpty(): string {
	return svg(
		`<circle cx="72" cy="66" r="10" fill="none" stroke="#3f3f46" stroke-width="3"/><text x="72" y="110" text-anchor="middle" font-size="16" fill="#52525b" ${FONT}>frei</text>`,
		"#0a0a0a",
	);
}

const pctColor = (p: number): string => (p >= 80 ? "#ef4444" : p >= 50 ? "#f59e0b" : "#22c55e");

function fmtReset(ms: number | null, now: number, long: boolean): string {
	if (!ms) return "";
	if (!long) return fmtDuration(ms - now);
	const d = new Date(ms);
	const days = ["So", "Mo", "Di", "Mi", "Do", "Fr", "Sa"];
	const hm = `${String(d.getHours()).padStart(2, "0")}:${String(d.getMinutes()).padStart(2, "0")}`;
	return ms - now < 24 * 3600 * 1000 ? hm : `${days[d.getDay()]} ${hm}`;
}

export interface UsageRow {
	name: string;
	percent: number;
	resets_at?: number | string;
}

export interface UsageSpend {
	enabled: boolean;
	used: number | null; // in Währungseinheiten (nicht minor)
	limit: number | null;
	percent: number | null;
	currency: string;
}

export interface UsageView {
	session?: UsageWindow;
	week?: UsageWindow;
	models?: UsageRow[]; // Wochenlimits je Modell (z. B. Fable)
	breakdown?: UsageRow[]; // Anteil der Woche nach Nutzung (Claude Code, Chats, Cowork …)
	spend?: UsageSpend | null;
	updated: number;
	note?: string; // status text when data is missing / stale
}

export const USAGE_MODES = 4;

function dots(mode: number): string {
	return [0, 1, 2, 3]
		.map((i) => `<circle cx="${54 + i * 12}" cy="138" r="3" fill="${i === mode ? "#e4e4e7" : "#52525b"}"/>`)
		.join("");
}

function usageRow(label: string, w: UsageWindow | undefined, y: number, now: number): string {
	if (!w) {
		return `<text x="10" y="${y}" font-size="17" font-weight="700" fill="#a1a1aa" ${FONT}>${esc(label)}</text><text x="134" y="${y}" text-anchor="end" font-size="20" fill="#52525b" ${FONT}>–</text>`;
	}
	const p = Math.round(w.used_percentage);
	const width = Math.round((Math.min(100, Math.max(0, p)) / 100) * 124);
	const reset = fmtReset(resetMs(w), now, true);
	return (
		`<text x="10" y="${y}" font-size="17" font-weight="700" fill="#a1a1aa" ${FONT}>${esc(label)}</text>` +
		`<text x="134" y="${y}" text-anchor="end" font-size="24" font-weight="800" fill="${pctColor(p)}" ${FONT}>${p}%</text>` +
		`<rect x="10" y="${y + 8}" width="124" height="8" rx="4" fill="#3f3f46"/>` +
		(width > 0 ? `<rect x="10" y="${y + 8}" width="${Math.max(width, 8)}" height="8" rx="4" fill="${pctColor(p)}"/>` : "") +
		(reset ? `<text x="10" y="${y + 33}" font-size="15" fill="#d4d4d8" ${FONT}>↻ ${esc(reset)}</text>` : "")
	);
}

/** Kompakte Zeile: Name links, Prozent rechts, dünner Balken darunter. */
function compactRow(label: string, percent: number, y: number, color: string): string {
	const p = Math.round(percent);
	const width = Math.round((Math.min(100, Math.max(0, p)) / 100) * 124);
	return (
		`<text x="10" y="${y}" font-size="15" font-weight="700" fill="#d4d4d8" ${FONT}>${esc(label.length > 9 ? label.slice(0, 8) + "…" : label)}</text>` +
		`<text x="134" y="${y}" text-anchor="end" font-size="17" font-weight="800" fill="${color}" ${FONT}>${p}%</text>` +
		`<rect x="10" y="${y + 6}" width="124" height="5" rx="2.5" fill="#3f3f46"/>` +
		(width > 0 ? `<rect x="10" y="${y + 6}" width="${Math.max(width, 5)}" height="5" rx="2.5" fill="${color}"/>` : "")
	);
}

const fmtMoney = (v: number | null | undefined, cur?: string | null): string =>
	typeof v === "number" ? `${v.toLocaleString("de-DE", { minimumFractionDigits: 2, maximumFractionDigits: 2 })} ${cur === "EUR" || !cur ? "€" : cur}` : "–";

const title = (t: string): string => `<text x="10" y="24" font-size="15" font-weight="700" fill="#a1a1aa" ${FONT}>${esc(t)}</text>`;
const empty = (t: string): string => `<text x="72" y="80" text-anchor="middle" font-size="15" fill="#71717a" ${FONT}>${esc(t)}</text>`;

/** mode 0: Sitzung + Woche, 1: Wochenlimits je Modell, 2: Aufteilung der Woche, 3: Extra-Nutzung */
export function renderUsage(u: UsageView | null, now: number, mode: number): string {
	const bg = "#18181b";
	if (!u || (!u.session && !u.week && !u.spend)) {
		return svg(
			`<text x="72" y="56" text-anchor="middle" font-size="20" font-weight="700" fill="#e4e4e7" ${FONT}>Usage</text>` +
				`<text x="72" y="88" text-anchor="middle" font-size="15" fill="#a1a1aa" ${FONT}>${esc(u?.note ?? "lädt…")}</text>`,
			bg,
		);
	}

	const age = now - u.updated;
	const isStale = age > 15 * 60 * 1000;
	const ageTxt = age < 3600e3 ? `${Math.round(age / 60e3)} min` : `${Math.round(age / 3600e3)} h`;
	const stale = isStale ? `<text x="72" y="142" text-anchor="middle" font-size="12" fill="#a1a1aa" ${FONT}>Stand vor ${ageTxt}</text>` : "";
	const footer = (m: number): string => (isStale ? stale : dots(m));

	if (mode === 1) {
		const rows = (u.models ?? []).slice(0, 3);
		const body = rows.length
			? rows.map((r, i) => compactRow(r.name, r.percent, 50 + i * 32, pctColor(r.percent))).join("") +
				(rows[0]?.resets_at ? `<text x="10" y="128" font-size="13" fill="#a1a1aa" ${FONT}>↻ ${esc(fmtReset(resetMs({ used_percentage: 0, resets_at: rows[0].resets_at }), now, true))}</text>` : "")
			: empty("keine Modell-Limits");
		return svg(title("Woche je Modell") + body + footer(mode), bg);
	}

	if (mode === 2) {
		const palette = ["#60a5fa", "#a78bfa", "#34d399", "#fbbf24"];
		const rows = (u.breakdown ?? []).filter((r) => r.percent > 0).sort((a, b) => b.percent - a.percent).slice(0, 3);
		const body = rows.length ? rows.map((r, i) => compactRow(r.name, r.percent, 50 + i * 30, palette[i % palette.length])).join("") : empty("keine Daten");
		return svg(title("Woche genutzt") + body + footer(mode), bg);
	}

	if (mode === 3) {
		const x = u.spend;
		let body: string;
		if (!x) {
			body = empty("keine Daten");
		} else if (!x.enabled) {
			body = `<text x="72" y="82" text-anchor="middle" font-size="26" font-weight="800" fill="#71717a" ${FONT}>aus</text>`;
		} else {
			const p = Math.round(x.percent ?? (x.limit ? ((x.used ?? 0) / x.limit) * 100 : 0));
			const width = Math.round((Math.min(100, Math.max(0, p)) / 100) * 124);
			body =
				`<text x="72" y="68" text-anchor="middle" font-size="26" font-weight="800" fill="${x.limit ? pctColor(p) : "#e4e4e7"}" ${FONT}>${esc(fmtMoney(x.used, x.currency))}</text>` +
				(x.limit
					? `<rect x="10" y="80" width="124" height="8" rx="4" fill="#3f3f46"/>` +
						(width > 0 ? `<rect x="10" y="80" width="${Math.max(width, 8)}" height="8" rx="4" fill="${pctColor(p)}"/>` : "") +
						`<text x="72" y="112" text-anchor="middle" font-size="15" fill="#a1a1aa" ${FONT}>von ${esc(fmtMoney(x.limit, x.currency))}</text>`
					: `<text x="72" y="100" text-anchor="middle" font-size="14" fill="#a1a1aa" ${FONT}>kein Limit</text>`);
		}
		return svg(title("Extra") + body + footer(mode), bg);
	}

	return svg(usageRow("Sitzung", u.session, 26, now) + usageRow("Woche", u.week, 92, now) + footer(0), bg);
}

export function renderOverview(sessions: Session[], blink: boolean): string {
	const n = (st: SessionState): number => sessions.filter((s) => s.state === st).length;
	const waiting = n("waiting");
	const bg = waiting && blink ? "#7c2d12" : "#18181b";
	const row = (st: SessionState, y: number): string =>
		`<circle cx="24" cy="${y - 8}" r="9" fill="${COLORS[st].bg}"/>` +
		`<text x="42" y="${y}" font-size="18" font-weight="600" fill="#d4d4d8" ${FONT}>${COLORS[st].label.toLowerCase()}</text>` +
		`<text x="134" y="${y + 1}" text-anchor="end" font-size="26" font-weight="800" fill="#ffffff" ${FONT}>${n(st)}</text>`;
	return svg(row("waiting", 40) + row("working", 82) + row("idle", 124), bg);
}

/** Zeilenumbruch für längere Texte (max. `maxLines`, Wortgrenzen bevorzugt). */
export function wrapText(text: string, width: number, maxLines: number): string[] {
	const words = text.split(/\s+/).filter(Boolean);
	const lines: string[] = [];
	let line = "";
	for (const w of words) {
		const next = line ? `${line} ${w}` : w;
		if (next.length <= width) {
			line = next;
			continue;
		}
		if (line) lines.push(line);
		line = w.length > width ? w.slice(0, width - 1) + "…" : w;
		if (lines.length === maxLines) break;
	}
	if (line && lines.length < maxLines) lines.push(line);
	if (lines.length === maxLines && words.join(" ").length > lines.join(" ").length) {
		lines[maxLines - 1] = lines[maxLines - 1].replace(/.?$/, "…");
	}
	return lines;
}

export interface AnswerView {
	n: number;
	label: string;
	kind: "answer" | "freetext" | "persistent";
	project: string;
	more: number; // weitere wartende Sessions
}

export function renderAnswer(a: AnswerView | null, opts: { blink: boolean; pressed?: boolean }): string {
	if (!a) {
		return svg(`<text x="72" y="80" text-anchor="middle" font-size="14" fill="#3f3f46" ${FONT}>keine Frage</text>`, "#0a0a0a");
	}
	const styles = {
		answer: { bg: "#1e293b", ring: "#f59e0b", badge: "#f59e0b", badgeFg: "#1c1917", hint: "" },
		persistent: { bg: "#1e293b", ring: "#ef4444", badge: "#ef4444", badgeFg: "#ffffff", hint: "lang drücken" },
		freetext: { bg: "#1e293b", ring: "#64748b", badge: "#64748b", badgeFg: "#ffffff", hint: "im Tab tippen" },
	}[a.kind];
	const bg = opts.pressed ? "#334155" : styles.bg;
	const lines = wrapText(a.label, 13, a.kind === "answer" ? 4 : 3);
	const startY = 64;
	const body = lines.map((l, i) => `<text x="10" y="${startY + i * 19}" font-size="16" font-weight="600" fill="#f1f5f9" ${FONT}>${esc(l)}</text>`).join("");
	const head =
		`<circle cx="22" cy="22" r="14" fill="${styles.badge}"/>` +
		`<text x="22" y="28" text-anchor="middle" font-size="17" font-weight="800" fill="${styles.badgeFg}" ${FONT}>${a.n}</text>` +
		`<text x="134" y="27" text-anchor="end" font-size="13" font-weight="600" fill="#94a3b8" ${FONT}>${esc(a.project.length > 10 ? a.project.slice(0, 9) + "…" : a.project)}${a.more ? ` +${a.more}` : ""}</text>`;
	const hint = styles.hint ? `<text x="72" y="136" text-anchor="middle" font-size="12" font-weight="600" fill="${styles.ring}" ${FONT}>${styles.hint}</text>` : "";
	const ring = `<rect x="2" y="2" width="140" height="140" rx="10" fill="none" stroke="${styles.ring}" stroke-width="${opts.blink && a.kind === "answer" ? 4 : 2}" opacity=".9"/>`;
	return svg(ring + head + body + hint, bg);
}

const MODE_COLORS: Record<string, string> = {
	default: "#64748b",
	acceptEdits: "#8b5cf6",
	plan: "#0ea5e9",
	auto: "#ef4444",
	bypassPermissions: "#ef4444",
};

export interface FocusView {
	project: string;
	state: SessionState;
	model?: string | null;
	mode?: string | null; // PermissionMode
	modeLabel?: string | null;
	effort?: string | null;
	tabLabel?: string;
}

/** „Aktiver Tab“: Projekt, Modell, Modus (und Effort, falls bekannt) der vorne liegenden Claude-Session. */
export function renderFocus(v: FocusView | null): string {
	if (!v) {
		return svg(
			`<text x="72" y="62" text-anchor="middle" font-size="14" fill="#52525b" ${FONT}>kein Claude</text><text x="72" y="82" text-anchor="middle" font-size="14" fill="#52525b" ${FONT}>im aktiven Tab</text>`,
			"#0a0a0a",
		);
	}
	const c = COLORS[v.state];
	const modeColor = MODE_COLORS[v.mode ?? "default"] ?? "#64748b";
	const model = (v.model ?? "Modell ?").replace(/^Claude\s+/i, "");
	const name = v.project.length > 11 ? v.project.slice(0, 10) + "…" : v.project;
	return svg(
		`<rect x="0" y="0" width="144" height="8" fill="${c.bg}"/>` +
			`<text x="10" y="32" font-size="16" font-weight="700" fill="#e4e4e7" ${FONT}>${esc(name)}</text>` +
			(v.tabLabel ? `<text x="134" y="32" text-anchor="end" font-size="13" fill="#71717a" ${FONT}>${esc(v.tabLabel)}</text>` : "") +
			`<text x="10" y="66" font-size="22" font-weight="800" fill="#ffffff" ${FONT}>${esc(model.length > 11 ? model.slice(0, 10) + "…" : model)}</text>` +
			(v.effort ? `<text x="10" y="88" font-size="14" font-weight="600" fill="#a1a1aa" ${FONT}>Effort: ${esc(v.effort)}</text>` : "") +
			`<rect x="10" y="102" width="124" height="30" rx="8" fill="${modeColor}"/>` +
			`<text x="72" y="123" text-anchor="middle" font-size="16" font-weight="800" fill="#ffffff" ${FONT}>${esc(v.modeLabel ?? "Modus ?")}</text>`,
		"#111827",
	);
}

/** Modell-Taste: aktiv = Modell der fokussierten Session; gedimmt, wenn gerade nicht umschaltbar. */
export function renderModelKey(label: string, opts: { active: boolean; enabled: boolean }): string {
	const fg = opts.enabled ? "#ffffff" : "#71717a";
	const ring = opts.active ? `<rect x="3" y="3" width="138" height="138" rx="10" fill="none" stroke="#22c55e" stroke-width="5"/>` : "";
	return svg(
		ring +
			`<text x="72" y="34" text-anchor="middle" font-size="13" font-weight="600" fill="#a1a1aa" ${FONT}>Modell</text>` +
			`<text x="72" y="82" text-anchor="middle" font-size="${label.length > 8 ? 20 : 26}" font-weight="800" fill="${fg}" ${FONT}>${esc(label)}</text>` +
			(opts.active ? `<text x="72" y="122" text-anchor="middle" font-size="13" font-weight="700" fill="#22c55e" ${FONT}>aktiv</text>` : ""),
		"#18181b",
	);
}

/** Modus-Taste: Farbe je Modus, aktiv hervorgehoben, riskante Modi mit „lang drücken“. */
export function renderModeKey(mode: string, label: string, opts: { active: boolean; enabled: boolean; risky: boolean }): string {
	const color = MODE_COLORS[mode] ?? "#64748b";
	const bg = opts.active ? color : "#18181b";
	const fg = opts.active ? "#ffffff" : opts.enabled ? color : "#52525b";
	return svg(
		`<rect x="3" y="3" width="138" height="138" rx="10" fill="none" stroke="${color}" stroke-width="${opts.active ? 0 : 3}"/>` +
			`<text x="72" y="34" text-anchor="middle" font-size="13" font-weight="600" fill="${opts.active ? "#ffffff" : "#a1a1aa"}" ${FONT}>Modus</text>` +
			`<text x="72" y="84" text-anchor="middle" font-size="26" font-weight="800" fill="${fg}" ${FONT}>${esc(label)}</text>` +
			(opts.risky && !opts.active ? `<text x="72" y="124" text-anchor="middle" font-size="12" font-weight="700" fill="${color}" ${FONT}>lang drücken</text>` : "") +
			(opts.active ? `<text x="72" y="124" text-anchor="middle" font-size="13" font-weight="700" fill="#ffffff" ${FONT}>aktiv</text>` : ""),
		bg,
	);
}

/** Ton-Taste: Lautsprecher grün (an) oder grau durchgestrichen (aus); kurzes Aufleuchten, wenn gerade ein Ton kam. */
export function renderSoundKey(opts: { on: boolean; flash: "waiting" | "done" | "test" | null; waiting: string; done: string }): string {
	const color = opts.on ? "#22c55e" : "#71717a";
	const flashColor = opts.flash === "waiting" ? "#f59e0b" : opts.flash === "done" ? "#22c55e" : opts.flash === "test" ? "#e4e4e7" : null;
	const name = (n: string): string => (n === "off" ? "–" : n);
	const speaker = `<path d="M40 60h13l17-15v50L53 80H40z" fill="${color}"/>`;
	const mark = opts.on
		? `<path d="M80 61q7 9 0 18M88 53q14 17 0 34" stroke="${color}" stroke-width="5" fill="none" stroke-linecap="round"/>`
		: `<path d="M82 60l18 20M100 60l-18 20" stroke="${color}" stroke-width="5" stroke-linecap="round"/>`;
	return svg(
		(flashColor ? `<rect x="3" y="3" width="138" height="138" rx="10" fill="none" stroke="${flashColor}" stroke-width="6"/>` : "") +
			`<text x="72" y="30" text-anchor="middle" font-size="13" font-weight="600" fill="#a1a1aa" ${FONT}>Ton</text>` +
			speaker +
			mark +
			`<text x="72" y="116" text-anchor="middle" font-size="18" font-weight="800" fill="${opts.on ? "#ffffff" : "#71717a"}" ${FONT}>${opts.on ? "an" : "aus"}</text>` +
			(opts.on
				? `<text x="72" y="134" text-anchor="middle" font-size="11" font-weight="600" fill="#a1a1aa" ${FONT}>${esc(`${name(opts.waiting)} · ${name(opts.done)}`)}</text>`
				: ""),
		"#18181b",
	);
}

const EFFORT_COLORS: Record<string, string> = {
	low: "#22c55e",
	medium: "#84cc16",
	high: "#f59e0b",
	xhigh: "#f97316",
	max: "#ef4444",
	auto: "#64748b",
};

/**
 * Effort-Taste: zeigt die gerade gewählte Stufe (kurz drücken blättert) und die aktive Stufe der Session.
 * Lang drücken setzt die gewählte Stufe.
 */
export function renderEffortKey(opts: { selected: string; active: string | null; index: number; total: number; enabled: boolean; armed: boolean }): string {
	const color = EFFORT_COLORS[opts.selected] ?? "#64748b";
	const isActive = opts.active === opts.selected;
	const dotsRow = Array.from({ length: opts.total }, (_, i) => {
		const x = 72 - ((opts.total - 1) * 11) / 2 + i * 11;
		return `<circle cx="${x}" cy="128" r="3.5" fill="${i === opts.index ? color : "#3f3f46"}"/>`;
	}).join("");
	const sub = isActive
		? `<text x="72" y="108" text-anchor="middle" font-size="13" font-weight="700" fill="${color}" ${FONT}>aktiv</text>`
		: `<text x="72" y="108" text-anchor="middle" font-size="12" font-weight="600" fill="#a1a1aa" ${FONT}>${opts.active ? `aktiv: ${esc(opts.active)} · ` : ""}lang = setzen</text>`;
	return svg(
		`<rect x="3" y="3" width="138" height="138" rx="10" fill="none" stroke="${color}" stroke-width="${opts.armed ? 6 : isActive ? 4 : 2}" opacity="${opts.enabled ? 1 : 0.4}"/>` +
			`<text x="72" y="32" text-anchor="middle" font-size="13" font-weight="600" fill="#a1a1aa" ${FONT}>Effort</text>` +
			`<text x="72" y="78" text-anchor="middle" font-size="${opts.selected.length > 5 ? 24 : 30}" font-weight="800" fill="${opts.enabled ? color : "#52525b"}" ${FONT}>${esc(opts.selected)}</text>` +
			sub +
			dotsRow,
		"#18181b",
	);
}
