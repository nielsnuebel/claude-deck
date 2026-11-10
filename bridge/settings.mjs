#!/usr/bin/env node
// Claude Deck – registers / removes the hooks and statusLine in ~/.claude/settings.json.
// Usage: node settings.mjs install <absolute-node-path>
//        node settings.mjs uninstall

import fs from "node:fs";
import os from "node:os";
import path from "node:path";

const [, , mode, nodeBin = process.execPath] = process.argv;
const HOME = os.homedir();
const DECK = process.env.CLAUDE_DECK_DIR || path.join(HOME, ".claude-deck");
const SETTINGS = path.join(process.env.CLAUDE_CONFIG_DIR || path.join(HOME, ".claude"), "settings.json");
const CONFIG = path.join(DECK, "config.json");
const MARK = ".claude-deck/bin/";

const EVENTS = {
	SessionStart: undefined,
	UserPromptSubmit: undefined,
	PreCompact: undefined,
	PostToolUse: "*",
	Notification: undefined,
	Stop: undefined,
	SessionEnd: undefined,
};

const q = (s) => `"${s.replace(/(["\\$`])/g, "\\$1")}"`;

function readJson(file, fallback) {
	try {
		return JSON.parse(fs.readFileSync(file, "utf8"));
	} catch (e) {
		if (e.code === "ENOENT") return fallback;
		throw new Error(`${file} ist kein gültiges JSON – bitte manuell prüfen (${e.message})`);
	}
}

const isOurs = (cmd) => typeof cmd === "string" && (cmd.includes(MARK) || cmd.includes(path.join(DECK, "bin") + path.sep));

function stripHooks(settings) {
	if (!settings.hooks) return;
	for (const ev of Object.keys(settings.hooks)) {
		const groups = Array.isArray(settings.hooks[ev]) ? settings.hooks[ev] : [];
		const kept = groups
			.map((g) => ({ ...g, hooks: (g.hooks || []).filter((h) => !isOurs(h.command)) }))
			.filter((g) => g.hooks.length > 0);
		if (kept.length) settings.hooks[ev] = kept;
		else delete settings.hooks[ev];
	}
	if (Object.keys(settings.hooks).length === 0) delete settings.hooks;
}

const settings = readJson(SETTINGS, {});
const config = readJson(CONFIG, {});

if (fs.existsSync(SETTINGS)) {
	const backup = `${SETTINGS}.claude-deck-backup-${new Date().toISOString().replace(/[:.]/g, "-")}`;
	fs.copyFileSync(SETTINGS, backup);
	console.log(`Backup: ${backup}`);
}

stripHooks(settings);

if (mode === "install") {
	const hookCmd = `${q(nodeBin)} ${q(path.join(DECK, "bin", "hook.mjs"))}`;
	const slCmd = `${q(nodeBin)} ${q(path.join(DECK, "bin", "statusline.mjs"))}`;

	settings.hooks ??= {};
	for (const [ev, matcher] of Object.entries(EVENTS)) {
		const group = { hooks: [{ type: "command", command: hookCmd, timeout: 5 }] };
		if (matcher !== undefined) group.matcher = matcher;
		(settings.hooks[ev] ??= []).push(group);
	}

	const prev = settings.statusLine;
	if (prev?.command && !isOurs(prev.command)) {
		config.chain = prev.command;
		config.chainPadding = prev.padding;
		console.log(`Bestehende statusLine wird weiter angezeigt (verkettet): ${prev.command}`);
	}
	settings.statusLine = { type: "command", command: slCmd, padding: prev?.padding ?? config.chainPadding ?? 0 };
} else if (mode === "uninstall") {
	if (settings.statusLine && isOurs(settings.statusLine.command)) {
		if (config.chain) {
			settings.statusLine = { type: "command", command: config.chain };
			if (config.chainPadding !== undefined) settings.statusLine.padding = config.chainPadding;
		} else {
			delete settings.statusLine;
		}
	}
	delete config.chain;
	delete config.chainPadding;
} else {
	console.error("Usage: settings.mjs install <node-path> | uninstall");
	process.exit(1);
}

fs.mkdirSync(path.dirname(SETTINGS), { recursive: true });
fs.mkdirSync(DECK, { recursive: true });
fs.writeFileSync(SETTINGS, JSON.stringify(settings, null, 2) + "\n");
fs.writeFileSync(CONFIG, JSON.stringify(config, null, 2) + "\n");
console.log(`${mode === "install" ? "Eingetragen" : "Entfernt"}: ${SETTINGS}`);
