#!/usr/bin/env node
// Claude Deck – statusLine bridge.
// Claude Code only hands rate_limits / context usage to the statusLine command, so this script
// mirrors them to ~/.claude-deck and then renders either your previous statusLine (chained) or a compact default.

import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawnSync } from "node:child_process";

const DIR = process.env.CLAUDE_DECK_DIR || path.join(os.homedir(), ".claude-deck");
const SESS = path.join(DIR, "sessions");

function readJson(file) {
	try {
		return JSON.parse(fs.readFileSync(file, "utf8"));
	} catch {
		return null;
	}
}

function writeAtomic(file, data) {
	const tmp = `${file}.${process.pid}.tmp`;
	fs.writeFileSync(tmp, JSON.stringify(data));
	fs.renameSync(tmp, file);
}

/** Effort/Thinking-Stufe, falls Claude Code sie mitliefert (Feldname je nach Version). */
function findEffort(d) {
	for (const src of [d, d.model, d.thinking, d.output_style]) {
		if (!src || typeof src !== "object") continue;
		for (const k of ["effort", "effort_level", "effortLevel", "reasoning_effort", "thinking_effort", "level"]) {
			if (typeof src[k] === "string" && src[k]) return src[k];
		}
	}
	return null;
}

/** Nur die Struktur (Schlüssel und Typen, keine Werte) – hilft beim Erkennen neuer Felder. */
function writeShape(d) {
	const shape = (v, depth) =>
		v && typeof v === "object" && !Array.isArray(v) && depth < 3
			? Object.fromEntries(Object.entries(v).map(([k, x]) => [k, shape(x, depth + 1)]))
			: Array.isArray(v) ? "array" : typeof v;
	try {
		fs.mkdirSync(path.join(DIR, "debug"), { recursive: true });
		fs.writeFileSync(path.join(DIR, "debug", "statusline-shape.json"), JSON.stringify(shape(d, 0), null, 2));
	} catch {}
}

let raw = "";
try {
	raw = fs.readFileSync(0, "utf8");
} catch {}

let d = {};
try {
	d = JSON.parse(raw);
} catch {}

const now = Date.now();

try {
	fs.mkdirSync(SESS, { recursive: true });

	if (d.rate_limits && (d.rate_limits.five_hour || d.rate_limits.seven_day)) {
		writeAtomic(path.join(DIR, "usage.json"), { ...d.rate_limits, updated: now });
	}

	const id = String(d.session_id || "").replace(/[^A-Za-z0-9._-]/g, "");
	if (id) {
		writeAtomic(path.join(SESS, `${id}.sl.json`), {
			ctx: d.context_window?.used_percentage ?? null,
			model: d.model?.display_name ?? null,
			modelId: d.model?.id ?? null,
			effort: findEffort(d),
			mode: d.permission_mode ?? d.permissionMode ?? null,
			cost: d.cost?.total_cost_usd ?? null,
			cwd: d.workspace?.current_dir ?? d.cwd ?? null,
			updated: now,
		});
	}
	writeShape(d);
} catch {
	// mirroring is best-effort
}

// Render
const cfg = readJson(path.join(DIR, "config.json")) || {};
if (cfg.chain) {
	const r = spawnSync("/bin/sh", ["-c", cfg.chain], { input: raw, encoding: "utf8", timeout: 5000 });
	process.stdout.write(r.stdout || "");
} else {
	const parts = [];
	if (d.model?.display_name) parts.push(d.model.display_name);
	if (d.workspace?.current_dir) parts.push(path.basename(d.workspace.current_dir));
	const ctx = d.context_window?.used_percentage;
	if (typeof ctx === "number") parts.push(`ctx ${Math.round(ctx)}%`);
	const fh = d.rate_limits?.five_hour?.used_percentage;
	const sd = d.rate_limits?.seven_day?.used_percentage;
	if (typeof fh === "number") parts.push(`5h ${Math.round(fh)}%`);
	if (typeof sd === "number") parts.push(`7d ${Math.round(sd)}%`);
	process.stdout.write(parts.join(" · "));
}
