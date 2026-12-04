#!/usr/bin/env node
// Claude Deck – Claude Code hook bridge.
// Writes one small state file per Claude Code session to ~/.claude-deck/sessions/<id>.json.
// Must never print to stdout (UserPromptSubmit stdout would be injected into the prompt) and must always exit 0.

import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { execFileSync } from "node:child_process";

const DIR = process.env.CLAUDE_DECK_DIR || path.join(os.homedir(), ".claude-deck");
const SESS = path.join(DIR, "sessions");

function readStdin() {
	try {
		return fs.readFileSync(0, "utf8");
	} catch {
		return "";
	}
}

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

/** Walk up the process tree to find the long-lived claude process (hooks run via /bin/sh -c). */
function findClaudePid() {
	let pid = process.ppid;
	for (let i = 0; i < 6 && pid > 1; i++) {
		try {
			const out = execFileSync("ps", ["-o", "ppid=,comm=", "-p", String(pid)], { encoding: "utf8", timeout: 1000 }).trim();
			const m = out.match(/^(\d+)\s+(.*)$/);
			if (!m) break;
			const comm = path.basename(m[2]).toLowerCase();
			if (comm.includes("claude")) return pid;
			pid = Number(m[1]);
		} catch {
			break;
		}
	}
	return null;
}

function main() {
	const raw = readStdin();
	if (!raw) return;
	let ev;
	try {
		ev = JSON.parse(raw);
	} catch {
		return;
	}
	const id = String(ev.session_id || "").replace(/[^A-Za-z0-9._-]/g, "");
	if (!id) return;
	// Headless Agent-SDK sessions (e.g. PhpStorm/Zed via claude-agent-acp) have no terminal to jump to – ignore them.
	if (String(process.env.CLAUDE_CODE_ENTRYPOINT || "").startsWith("sdk")) return;

	fs.mkdirSync(SESS, { recursive: true });
	const file = path.join(SESS, `${id}.json`);
	const event = ev.hook_event_name;

	if (event === "SessionEnd") {
		for (const f of [file, path.join(SESS, `${id}.sl.json`)]) {
			try {
				fs.unlinkSync(f);
			} catch {}
		}
		return;
	}

	const now = Date.now();
	const cur = readJson(file) || { id, started: now };
	let state = cur.state || "idle";

	switch (event) {
		case "SessionStart":
			state = "idle";
			break;
		case "UserPromptSubmit":
		case "PreCompact":
			state = "working";
			break;
		case "PostToolUse":
			// A tool finished → Claude is (still) working; also clears "waiting" after a permission was granted.
			state = "working";
			break;
		case "Notification": {
			const type = ev.notification_type || "";
			const msg = String(ev.message || "").toLowerCase();
			if (type === "permission_prompt" || type === "elicitation_dialog" || (!type && msg.includes("permission"))) {
				state = "waiting";
			} else if (type === "idle_prompt" || (!type && msg.includes("waiting for your input"))) {
				state = "idle";
			}
			break;
		}
		case "Stop":
			state = "idle";
			break;
		default:
			break;
	}

	if (state !== cur.state) cur.since = now;
	cur.state = state;
	cur.event = event;
	cur.updated = now;
	if (ev.cwd) cur.cwd = ev.cwd;
	if (ev.permission_mode) cur.mode = ev.permission_mode;
	if (ev.transcript_path) cur.transcript = ev.transcript_path;
	if (process.env.ITERM_SESSION_ID) cur.iterm = process.env.ITERM_SESSION_ID;
	if (process.env.TERM_PROGRAM) cur.term = process.env.TERM_PROGRAM;
	if (!cur.pid) cur.pid = findClaudePid();

	writeAtomic(file, cur);
}

try {
	main();
} catch {
	// never break Claude Code
}
process.exit(0);
