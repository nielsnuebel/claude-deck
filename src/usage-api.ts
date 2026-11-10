// Plan usage straight from Anthropic – the same (undocumented) endpoint Claude Code's /usage uses.
// Token: Claude Code's OAuth login from the macOS Keychain ("Claude Code-credentials"). Read-only:
// we never refresh the token ourselves (that could log Claude Code out); if it's expired we wait for
// Claude Code to refresh it and fall back to the statusLine data meanwhile.

import { execFile } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

const URL = "https://api.anthropic.com/api/oauth/usage";
const OK_INTERVAL = 3 * 60_000;
const RETRY_INTERVAL = 60_000;
const BACKOFF_INTERVAL = 10 * 60_000;

export interface ApiWindow {
	utilization: number;
	resets_at?: string | null;
}

export interface ExtraUsage {
	is_enabled: boolean;
	monthly_limit?: number | null;
	used_credits?: number | null;
	utilization?: number | null;
	currency?: string | null;
}

export interface ApiLimit {
	kind: string; // session | weekly_all | weekly_scoped …
	percent: number;
	resets_at?: string | null;
	scope?: { model?: { display_name?: string | null } | null; surface?: string | null } | null;
}

export interface ApiSpend {
	used?: { amount_minor: number; currency: string; exponent: number } | null;
	limit?: { amount_minor: number; currency: string; exponent: number } | null;
	percent?: number | null;
	enabled?: boolean;
}

export interface ApiUsage {
	limits?: ApiLimit[] | null;
	spend?: ApiSpend | null;
	seven_day_breakdown?: { rows?: { key: string; display_name: string; percent: number }[] } | null;
	five_hour?: ApiWindow | null;
	seven_day?: ApiWindow | null;
	seven_day_opus?: ApiWindow | null;
	seven_day_sonnet?: ApiWindow | null;
	extra_usage?: ExtraUsage | null;
	fetched: number;
}

type Log = (level: "info" | "warn", msg: string) => void;

let latest: ApiUsage | null = null;
let status = "lädt…";
let nextAt = 0;
let inflight = false;
let lastRaw = "";

interface Token {
	accessToken: string;
	expiresAt?: number;
}

function parseCreds(raw: string): Token | null {
	try {
		const j = JSON.parse(raw);
		const o = j.claudeAiOauth ?? j;
		return o?.accessToken ? { accessToken: o.accessToken, expiresAt: o.expiresAt } : null;
	} catch {
		return null;
	}
}

function readToken(): Promise<Token | null> {
	return new Promise((resolve) => {
		execFile("security", ["find-generic-password", "-s", "Claude Code-credentials", "-w"], { timeout: 5000 }, (err, stdout) => {
			if (!err) {
				const t = parseCreds(stdout.trim());
				if (t) return resolve(t);
			}
			// Fallback: file-based credentials (used when the Keychain isn't available)
			try {
				resolve(parseCreds(fs.readFileSync(path.join(os.homedir(), ".claude", ".credentials.json"), "utf8")));
			} catch {
				resolve(null);
			}
		});
	});
}

async function fetchOnce(log: Log): Promise<void> {
	const now = Date.now();
	const token = await readToken();
	if (!token) {
		status = "kein Login gefunden";
		nextAt = now + BACKOFF_INTERVAL;
		return;
	}
	if (token.expiresAt && token.expiresAt < now) {
		status = "Login abgelaufen";
		nextAt = now + RETRY_INTERVAL;
		return;
	}

	try {
		const res = await fetch(URL, {
			headers: {
				Authorization: `Bearer ${token.accessToken}`,
				"anthropic-beta": "oauth-2025-04-20",
				"Content-Type": "application/json",
				"User-Agent": "claude-deck/0.2",
			},
			signal: AbortSignal.timeout(10_000),
		});
		if (res.status === 200) {
			const json = (await res.json()) as Omit<ApiUsage, "fetched">;
			latest = { ...json, fetched: now };
			status = "ok";
			nextAt = now + OK_INTERVAL;
			const raw = JSON.stringify(json);
			if (raw !== lastRaw) {
				lastRaw = raw;
				log("info", `usage api: ${raw}`); // contains no secrets – helps verifying field semantics
			}
		} else if (res.status === 401 || res.status === 403) {
			status = "Login abgelaufen";
			nextAt = now + RETRY_INTERVAL;
		} else if (res.status === 429) {
			status = "Rate-Limit";
			nextAt = now + BACKOFF_INTERVAL;
		} else {
			status = `HTTP ${res.status}`;
			nextAt = now + BACKOFF_INTERVAL;
			log("warn", `usage api HTTP ${res.status}: ${(await res.text()).slice(0, 300)}`);
		}
	} catch (e) {
		status = "offline";
		nextAt = now + RETRY_INTERVAL;
		log("warn", `usage api failed: ${(e as Error).message}`);
	}
}

/** Non-blocking: triggers a refresh when due. */
export function pollApiUsage(log: Log, force = false): void {
	if (inflight || (!force && Date.now() < nextAt)) return;
	inflight = true;
	void fetchOnce(log).finally(() => {
		inflight = false;
	});
}

export const getApiUsage = (): ApiUsage | null => latest;
export const getApiStatus = (): string => status;
