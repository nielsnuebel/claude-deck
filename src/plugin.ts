import streamDeck, { action, type KeyAction, type KeyDownEvent, type DidReceiveSettingsEvent, type KeyUpEvent, type SendToPluginEvent, SingletonAction, type WillAppearEvent, type WillDisappearEvent } from "@elgato/streamdeck";
import type { JsonObject, JsonValue } from "@elgato/utils";

import { focusedTab, focusSession, KEY_DOWN, KEY_ENTER, KEY_SHIFT_TAB, KEY_UP, lastTypeError, readSessionTail, refreshFocusedTab, sendKeys, tabPositions } from "./iterm";
import { EFFORT_LEVELS, type EffortLevel, effortFromScreen, isEffort, rememberEffort, storedEffort } from "./effort";
import { detectMode, MODE_LABELS, normalizeMode, type PermissionMode, promptInput, RISKY_MODES } from "./screen";
import { type Menu, parseMenu } from "./menu";
import { renderAnswer, renderEffortKey, renderEmpty, renderFocus, renderModeKey, renderModelKey, renderOverview, renderSession, renderSoundKey, renderUsage, toDataUrl, USAGE_MODES, type UsageRow, type UsageView } from "./render";
import { applySoundSettings, checkSounds, lastSound, playSound, SOUND_OFF, soundFor, soundSettings, soundSettingsLoaded, type SoundSettings } from "./sound";
import { loadSessions, loadUsage, type Session, type Window } from "./state";
import { getApiStatus, getApiUsage, pollApiUsage, type ApiWindow } from "./usage-api";

const TICK_MS = 500;
const imageCache = new Map<string, string>();

async function paint<T extends JsonObject>(a: KeyAction<T>, svg: string): Promise<void> {
	if (imageCache.get(a.id) === svg) return;
	imageCache.set(a.id, svg);
	await a.setImage(toDataUrl(svg));
}

interface Slot {
	session: Session;
	label?: string;
}

/** Sessions in iTerm order (window, tab, pane); non-iTerm sessions after, by start time. */
function orderedSessions(now: number): Slot[] {
	const tabs = tabPositions();
	const windows = [...new Set([...tabs.values()].map((p) => p.win))].sort((a, b) => a - b);
	const rows = loadSessions(now).map((session) => {
		const pos = session.itermUuid ? tabs.get(session.itermUuid) : undefined;
		const label = pos ? (windows.length > 1 ? `${windows.indexOf(pos.win) + 1}·${pos.tab}` : `T${pos.tab}`) : undefined;
		return { session, pos, label };
	});
	rows.sort((a, b) => {
		if (a.pos && b.pos) return a.pos.win - b.pos.win || a.pos.tab - b.pos.tab || a.pos.pane - b.pos.pane;
		if (a.pos) return -1;
		if (b.pos) return 1;
		return a.session.started - b.session.started;
	});
	return rows.map(({ session, label }) => ({ session, label }));
}

/** Key instances of an action, sorted by device, row, column → slot index. */
function sortedKeys<T extends JsonObject>(act: SingletonAction<T>): KeyAction<T>[] {
	const keys = [...act.actions].filter((a): a is KeyAction<T> => a.isKey());
	return keys.sort((a, b) => {
		const ca = a.coordinates ?? { row: 0, column: 0 };
		const cb = b.coordinates ?? { row: 0, column: 0 };
		return a.device.id.localeCompare(b.device.id) || ca.row - cb.row || ca.column - cb.column;
	});
}

@action({ UUID: "de.niels-nuebel.claudedeck.session" })
class SessionKey extends SingletonAction {
	slots: Slot[] = [];

	override onWillAppear(ev: WillAppearEvent): void {
		imageCache.delete(ev.action.id);
		tick();
	}

	override onWillDisappear(ev: WillDisappearEvent): void {
		imageCache.delete(ev.action.id);
	}

	override async onKeyDown(ev: KeyDownEvent): Promise<void> {
		const idx = sortedKeys(this).findIndex((a) => a.id === ev.action.id);
		const slot = this.slots[idx];
		if (!slot) return;
		const r = await focusSession(slot.session.itermUuid, slot.session.term);
		if (!r.ok) {
			streamDeck.logger.warn(`focus ${slot.session.project} failed: ${r.detail}`);
			await ev.action.showAlert();
		}
	}

	render(slots: Slot[], now: number, blink: boolean): void {
		this.slots = slots;
		sortedKeys(this).forEach((a, i) => {
			const slot = slots[i];
			void paint(a, slot ? renderSession(slot.session, { now, blink, tabLabel: slot.label }) : renderEmpty());
		});
	}
}

@action({ UUID: "de.niels-nuebel.claudedeck.overview" })
class OverviewKey extends SingletonAction {
	slots: Slot[] = [];

	override onWillAppear(ev: WillAppearEvent): void {
		imageCache.delete(ev.action.id);
		tick();
	}

	override onWillDisappear(ev: WillDisappearEvent): void {
		imageCache.delete(ev.action.id);
	}

	/** Jumps to the session that needs you: waiting first, then the most recently finished one. */
	override async onKeyDown(ev: KeyDownEvent): Promise<void> {
		const waiting = this.slots.find((s) => s.session.state === "waiting");
		const idle = this.slots.filter((s) => s.session.state === "idle").sort((a, b) => b.session.since - a.session.since)[0];
		const target = waiting ?? idle;
		if (!target) return void (await ev.action.showOk());
		const r = await focusSession(target.session.itermUuid, target.session.term);
		if (!r.ok) {
			streamDeck.logger.warn(`focus ${target.session.project} failed: ${r.detail}`);
			await ev.action.showAlert();
		}
	}

	render(slots: Slot[], blink: boolean): void {
		this.slots = slots;
		const svg = renderOverview(
			slots.map((s) => s.session),
			blink,
		);
		for (const a of sortedKeys(this)) void paint(a, svg);
	}
}

type UsageSettings = { mode?: number };

/** Jede Usage-Taste hat ihre eigene Ansicht; sie wird in den Tasten-Einstellungen gespeichert (überlebt Neustarts). */
@action({ UUID: "de.niels-nuebel.claudedeck.usage" })
class UsageKey extends SingletonAction<UsageSettings> {
	private modes = new Map<string, number>();

	override onWillAppear(ev: WillAppearEvent<UsageSettings>): void {
		this.modes.set(ev.action.id, (ev.payload.settings.mode ?? 0) % USAGE_MODES);
		imageCache.delete(ev.action.id);
		tick();
	}

	override onWillDisappear(ev: WillDisappearEvent<UsageSettings>): void {
		this.modes.delete(ev.action.id);
		imageCache.delete(ev.action.id);
	}

	override async onKeyDown(ev: KeyDownEvent<UsageSettings>): Promise<void> {
		const mode = ((this.modes.get(ev.action.id) ?? 0) + 1) % USAGE_MODES;
		this.modes.set(ev.action.id, mode);
		tick();
		await ev.action.setSettings({ mode });
	}

	render(now: number): void {
		const view = usageView();
		for (const a of sortedKeys(this)) void paint(a, renderUsage(view, now, this.modes.get(a.id) ?? 0));
	}
}

// ---------- Antwort-Tasten ----------

interface MenuState {
	sessionId: string;
	uuid: string;
	term?: string;
	project: string;
	menu: Menu;
	more: number;
}

const LONG_PRESS_MS = 700;
let menuState: MenuState | null = null;
let menuInflight = false;
let menuNextAt = 0;

/** Liest das Menü der am längsten wartenden Session (nur wenn eine wartet). */
function pollMenu(slots: Slot[]): void {
	const waiting = slots
		.filter((s) => s.session.state === "waiting" && s.session.itermUuid)
		.sort((a, b) => a.session.since - b.session.since);
	const target = waiting[0]?.session;
	if (!target) {
		menuState = null;
		return;
	}
	if (menuState && menuState.sessionId !== target.id) menuState = null;
	if (menuState) menuState.more = waiting.length - 1;
	if (menuInflight || Date.now() < menuNextAt) return;

	menuInflight = true;
	menuNextAt = Date.now() + 900;
	void readSessionTail(target.itermUuid!)
		.then((text) => {
			const menu = text ? parseMenu(text) : null;
			menuState = menu
				? { sessionId: target.id, uuid: target.itermUuid!, term: target.term, project: target.project, menu, more: waiting.length - 1 }
				: null;
		})
		.finally(() => {
			menuInflight = false;
		});
}

@action({ UUID: "de.niels-nuebel.claudedeck.answer" })
class AnswerKey extends SingletonAction {
	private downAt = new Map<string, number>();

	override onWillAppear(ev: WillAppearEvent): void {
		imageCache.delete(ev.action.id);
		tick();
	}

	override onWillDisappear(ev: WillDisappearEvent): void {
		imageCache.delete(ev.action.id);
	}

	override onKeyDown(ev: KeyDownEvent): void {
		this.downAt.set(ev.action.id, Date.now());
		tick();
	}

	override async onKeyUp(ev: KeyUpEvent): Promise<void> {
		const log = (msg: string): void => void streamDeck.logger.info(`answer-key: ${msg}`);
		const held = Date.now() - (this.downAt.get(ev.action.id) ?? Date.now());
		this.downAt.delete(ev.action.id);

		const idx = sortedKeys(this).findIndex((a) => a.id === ev.action.id);
		const state = menuState;
		const option = state?.menu.options[idx];
		log(`press key #${idx + 1}, held ${held} ms, menu ${state ? `${state.project} (${state.menu.options.length} options)` : "none"}`);
		if (!state || !option) return;

		if (option.kind === "freetext") {
			const r = await focusSession(state.uuid, state.term);
			log(`option ${option.n} is free text → focus tab: ${r.ok ? "ok" : r.detail}`);
			if (!r.ok) await ev.action.showAlert();
			return;
		}
		if (option.kind === "persistent" && held < LONG_PRESS_MS) {
			log(`option ${option.n} needs long press (${held} < ${LONG_PRESS_MS} ms)`);
			await ev.action.showAlert();
			return;
		}

		// Unmittelbar vorher prüfen, ob genau dieses Menü noch angezeigt wird.
		const text = await readSessionTail(state.uuid);
		const live = text ? parseMenu(text) : null;
		const liveLabel = live?.options.find((o) => o.n === option.n)?.label;
		if (liveLabel !== option.label) {
			log(`menu changed before typing (read ${text === null ? "failed" : "ok"}, expected "${option.label}", found ${liveLabel === undefined ? "nothing" : `"${liveLabel}"`})`);
			menuState = null;
			await ev.action.showAlert();
			return;
		}

		// Cursor per Pfeiltasten auf die Option bewegen, nachprüfen, erst dann Enter.
		const current = live!.options.find((o) => o.selected)?.n;
		if (current === undefined) {
			log("no cursor found in menu → abort");
			menuState = null;
			await ev.action.showAlert();
			return;
		}
		const delta = option.n - current;
		const moves = Array.from({ length: Math.abs(delta) }, () => (delta > 0 ? KEY_DOWN : KEY_UP));
		let ok = await sendKeys(state.uuid, moves);
		if (ok && moves.length) {
			await new Promise((r) => setTimeout(r, 250));
			const after = await readSessionTail(state.uuid);
			const sel = after ? parseMenu(after)?.options.find((o) => o.selected) : undefined;
			if (sel?.n !== option.n || sel.label !== option.label) {
				log(`cursor check failed (wanted ${option.n}, cursor on ${sel ? `${sel.n} "${sel.label}"` : "nothing"}) → no Enter`);
				menuState = null;
				await ev.action.showAlert();
				return;
			}
		}
		if (ok) ok = await sendKeys(state.uuid, [KEY_ENTER]);
		log(`selected ${option.n} in ${state.project} (moved ${delta}) → ${ok ? "ok" : `FAILED: ${lastTypeError}`}`);
		menuState = null;
		menuNextAt = Date.now() + 1500; // Bildschirm kurz neu aufbauen lassen
		if (ok) await ev.action.showOk();
		else await ev.action.showAlert();
	}

	render(blink: boolean): void {
		const st = menuState;
		sortedKeys(this).forEach((a, i) => {
			const o = st?.menu.options[i];
			void paint(
				a,
				renderAnswer(o && st ? { n: o.n, label: o.label, kind: o.kind, project: st.project, more: st.more } : null, {
					blink,
					pressed: this.downAt.has(a.id),
				}),
			);
		});
	}
}

// ---------- Aktiver Tab, Modell, Modus ----------

let lastSlots: Slot[] = [];
const sleep = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms));

interface FocusInfo {
	slot: Slot;
	mode: PermissionMode | null;
}

/** Claude-Session im vordersten iTerm-Tab (Modus bevorzugt aus der Fußzeile, sonst aus den Hooks). */
function focusInfo(): FocusInfo | null {
	const f = focusedTab();
	if (!f) return null;
	const slot = lastSlots.find((s) => s.session.itermUuid === f.uuid);
	if (!slot) return null;
	return { slot, mode: detectMode(f.tail) ?? normalizeMode(slot.session.mode) };
}

const MODEL_PRESETS: Record<string, { label: string; match: RegExp | null }> = {
	opus: { label: "Opus", match: /opus/i },
	sonnet: { label: "Sonnet", match: /sonnet/i },
	haiku: { label: "Haiku", match: /haiku/i },
	fable: { label: "Fable", match: /fable/i },
	opusplan: { label: "Opus Plan", match: null },
	default: { label: "Standard", match: null },
};

type ModelSettings = { model?: string; label?: string };
type ModeSettings = { mode?: PermissionMode };

function modelOf(settings: ModelSettings): { alias: string; label: string; match: RegExp | null } {
	const alias = (settings.model ?? "opus").trim() || "opus";
	const preset = MODEL_PRESETS[alias];
	return { alias, label: settings.label?.trim() || preset?.label || alias, match: preset ? preset.match : null };
}

@action({ UUID: "de.niels-nuebel.claudedeck.focus" })
class FocusKey extends SingletonAction {
	override onWillAppear(ev: WillAppearEvent): void {
		imageCache.delete(ev.action.id);
		tick();
	}

	override onWillDisappear(ev: WillDisappearEvent): void {
		imageCache.delete(ev.action.id);
	}

	override async onKeyDown(ev: KeyDownEvent): Promise<void> {
		const fi = focusInfo();
		if (!fi) return void (await ev.action.showAlert());
		const r = await focusSession(fi.slot.session.itermUuid, fi.slot.session.term);
		if (!r.ok) await ev.action.showAlert();
	}

	render(): void {
		const fi = focusInfo();
		const svgText = renderFocus(
			fi
				? {
						project: fi.slot.session.project,
						state: fi.slot.session.state,
						model: fi.slot.session.model,
						mode: fi.mode,
						modeLabel: fi.mode ? MODE_LABELS[fi.mode] : null,
						effort: currentEffort(fi),
						tabLabel: fi.slot.label,
					}
				: null,
		);
		for (const a of sortedKeys(this)) void paint(a, svgText);
	}
}

@action({ UUID: "de.niels-nuebel.claudedeck.model" })
class ModelKey extends SingletonAction<ModelSettings> {
	private settings = new Map<string, ModelSettings>();

	override onWillAppear(ev: WillAppearEvent<ModelSettings>): void {
		this.settings.set(ev.action.id, ev.payload.settings);
		imageCache.delete(ev.action.id);
		tick();
	}

	override onDidReceiveSettings(ev: DidReceiveSettingsEvent<ModelSettings>): void {
		this.settings.set(ev.action.id, ev.payload.settings);
		imageCache.delete(ev.action.id);
		tick();
	}

	override onWillDisappear(ev: WillDisappearEvent<ModelSettings>): void {
		this.settings.delete(ev.action.id);
		imageCache.delete(ev.action.id);
	}

	override async onKeyDown(ev: KeyDownEvent<ModelSettings>): Promise<void> {
		const log = (msg: string): void => void streamDeck.logger.info(`model-key: ${msg}`);
		const m = modelOf(this.settings.get(ev.action.id) ?? {});
		const fi = focusInfo();
		if (!fi) {
			log(`${m.alias}: no Claude session in the active iTerm tab`);
			return void (await ev.action.showAlert());
		}
		const s = fi.slot.session;
		if (s.state !== "idle") {
			log(`${m.alias}: ${s.project} is ${s.state} – only switch when ready`);
			return void (await ev.action.showAlert());
		}
		const tail = await readSessionTail(s.itermUuid!, 20);
		const input = tail === null ? null : promptInput(tail);
		if (input !== "") {
			log(`${m.alias}: input line ${input === null ? "not found" : `not empty ("${input.slice(0, 30)}")`} – not typing`);
			return void (await ev.action.showAlert());
		}
		let ok = await sendKeys(s.itermUuid!, [`/model ${m.alias}`]);
		await sleep(300);
		if (ok) ok = await sendKeys(s.itermUuid!, [KEY_ENTER]);
		log(`${m.alias} → ${s.project}: ${ok ? "ok" : `FAILED: ${lastTypeError}`}`);
		refreshFocusedTab();
		if (ok) await ev.action.showOk();
		else await ev.action.showAlert();
	}

	render(): void {
		const fi = focusInfo();
		const current = `${fi?.slot.session.modelId ?? ""} ${fi?.slot.session.model ?? ""}`;
		for (const a of sortedKeys(this)) {
			const m = modelOf(this.settings.get(a.id) ?? {});
			const active = !!fi && !!m.match && m.match.test(current) && !/plan/i.test(current) === (m.alias !== "opusplan");
			void paint(a, renderModelKey(m.label, { active, enabled: fi?.slot.session.state === "idle" }));
		}
	}
}

@action({ UUID: "de.niels-nuebel.claudedeck.mode" })
class ModeKey extends SingletonAction<ModeSettings> {
	private settings = new Map<string, ModeSettings>();
	private downAt = new Map<string, number>();
	private busy = false;

	override onWillAppear(ev: WillAppearEvent<ModeSettings>): void {
		this.settings.set(ev.action.id, ev.payload.settings);
		imageCache.delete(ev.action.id);
		tick();
	}

	override onDidReceiveSettings(ev: DidReceiveSettingsEvent<ModeSettings>): void {
		this.settings.set(ev.action.id, ev.payload.settings);
		imageCache.delete(ev.action.id);
		tick();
	}

	override onWillDisappear(ev: WillDisappearEvent<ModeSettings>): void {
		this.settings.delete(ev.action.id);
		imageCache.delete(ev.action.id);
	}

	override onKeyDown(ev: KeyDownEvent<ModeSettings>): void {
		this.downAt.set(ev.action.id, Date.now());
	}

	override async onKeyUp(ev: KeyUpEvent<ModeSettings>): Promise<void> {
		const log = (msg: string): void => void streamDeck.logger.info(`mode-key: ${msg}`);
		const held = Date.now() - (this.downAt.get(ev.action.id) ?? Date.now());
		this.downAt.delete(ev.action.id);
		const target: PermissionMode = this.settings.get(ev.action.id)?.mode ?? "plan";
		const risky = RISKY_MODES.includes(target);

		if (this.busy) return;
		const fi = focusInfo();
		if (!fi) {
			log(`${target}: no Claude session in the active iTerm tab`);
			return void (await ev.action.showAlert());
		}
		const s = fi.slot.session;
		if (s.state !== "idle") {
			// Beim Durchschalten würden kurz andere Modi aktiv – nur wenn Claude gerade nichts tut.
			log(`${target}: ${s.project} is ${s.state} – only switch when ready`);
			return void (await ev.action.showAlert());
		}
		if (risky && held < LONG_PRESS_MS) {
			log(`${target}: needs long press (${held} ms)`);
			return void (await ev.action.showAlert());
		}

		this.busy = true;
		try {
			const read = async (): Promise<PermissionMode | null> => {
				const t = await readSessionTail(s.itermUuid!, 14);
				return t === null ? null : detectMode(t);
			};
			let current = await read();
			for (let i = 0; i < 6 && current !== target && current !== null; i++) {
				if (!(await sendKeys(s.itermUuid!, [KEY_SHIFT_TAB]))) break;
				await sleep(350);
				current = await read();
			}
			if (current === target) {
				log(`${s.project} → ${target} ok`);
				await ev.action.showOk();
				return;
			}
			// Nicht erreicht: niemals in einem riskanten Modus stehen bleiben.
			for (let i = 0; i < 5 && current !== null && RISKY_MODES.includes(current) && !risky; i++) {
				await sendKeys(s.itermUuid!, [KEY_SHIFT_TAB]);
				await sleep(350);
				current = await read();
			}
			log(`${s.project}: could not reach ${target} (now ${current ?? "unknown"}) – mode may not be enabled`);
			await ev.action.showAlert();
		} finally {
			this.busy = false;
			refreshFocusedTab();
		}
	}

	render(): void {
		const fi = focusInfo();
		for (const a of sortedKeys(this)) {
			const mode: PermissionMode = this.settings.get(a.id)?.mode ?? "plan";
			void paint(
				a,
				renderModeKey(mode, MODE_LABELS[mode], {
					active: fi?.mode === mode,
					enabled: fi?.slot.session.state === "idle",
					risky: RISKY_MODES.includes(mode),
				}),
			);
		}
	}
}

/** Aktive Effort-Stufe der Session: Statusline > Terminal-Hinweis > zuletzt über das Deck gesetzt. */
function currentEffort(fi: FocusInfo | null): EffortLevel | null {
	if (!fi) return null;
	const s = fi.slot.session;
	if (isEffort(s.effort)) return s.effort.toLowerCase() as EffortLevel;
	const tail = focusedTab()?.tail;
	return (tail ? effortFromScreen(tail) : null) ?? storedEffort(s.id);
}

const EFFORT_PREVIEW_MS = 6000;

/** Effort: kurz drücken blättert durch die Stufen, lang drücken setzt die gewählte Stufe (/effort …). */
@action({ UUID: "de.niels-nuebel.claudedeck.effort" })
class EffortKey extends SingletonAction {
	private selection = new Map<string, { index: number; at: number }>();
	private downAt = new Map<string, number>();

	override onWillAppear(ev: WillAppearEvent): void {
		imageCache.delete(ev.action.id);
		tick();
	}

	override onWillDisappear(ev: WillDisappearEvent): void {
		this.selection.delete(ev.action.id);
		imageCache.delete(ev.action.id);
	}

	override onKeyDown(ev: KeyDownEvent): void {
		this.downAt.set(ev.action.id, Date.now());
	}

	private selectedIndex(id: string, active: EffortLevel | null): number {
		const sel = this.selection.get(id);
		if (sel && Date.now() - sel.at < EFFORT_PREVIEW_MS) return sel.index;
		return Math.max(0, EFFORT_LEVELS.indexOf(active ?? "high"));
	}

	override async onKeyUp(ev: KeyUpEvent): Promise<void> {
		const log = (msg: string): void => void streamDeck.logger.info(`effort-key: ${msg}`);
		const held = Date.now() - (this.downAt.get(ev.action.id) ?? Date.now());
		this.downAt.delete(ev.action.id);
		const fi = focusInfo();
		const idx = this.selectedIndex(ev.action.id, currentEffort(fi));

		if (held < LONG_PRESS_MS) {
			this.selection.set(ev.action.id, { index: (idx + 1) % EFFORT_LEVELS.length, at: Date.now() });
			tick();
			return;
		}

		const level = EFFORT_LEVELS[idx];
		if (!fi) {
			log(`${level}: no Claude session in the active iTerm tab`);
			return void (await ev.action.showAlert());
		}
		const s = fi.slot.session;
		if (s.state !== "idle") {
			log(`${level}: ${s.project} is ${s.state} – only switch when ready`);
			return void (await ev.action.showAlert());
		}
		const tail = await readSessionTail(s.itermUuid!, 20);
		const input = tail === null ? null : promptInput(tail);
		if (input !== "") {
			log(`${level}: input line ${input === null ? "not found" : "not empty"} – not typing`);
			return void (await ev.action.showAlert());
		}
		let ok = await sendKeys(s.itermUuid!, [`/effort ${level}`]);
		await sleep(300);
		if (ok) ok = await sendKeys(s.itermUuid!, [KEY_ENTER]);
		log(`${level} → ${s.project}: ${ok ? "ok" : `FAILED: ${lastTypeError}`}`);
		if (ok) {
			rememberEffort(s.id, level);
			this.selection.delete(ev.action.id);
			refreshFocusedTab();
			await ev.action.showOk();
		} else {
			await ev.action.showAlert();
		}
	}

	render(): void {
		const fi = focusInfo();
		const active = currentEffort(fi);
		for (const a of sortedKeys(this)) {
			const idx = this.selectedIndex(a.id, active);
			void paint(
				a,
				renderEffortKey({
					selected: EFFORT_LEVELS[idx],
					active,
					index: idx,
					total: EFFORT_LEVELS.length,
					enabled: fi?.slot.session.state === "idle",
					armed: this.downAt.has(a.id) && Date.now() - (this.downAt.get(a.id) ?? 0) >= LONG_PRESS_MS,
				}),
			);
		}
	}
}

// ---------- Ton ----------

const SOUND_FLASH_MS = 1200;

async function saveSoundSettings(s: SoundSettings): Promise<void> {
	applySoundSettings(s);
	tick();
	await streamDeck.settings.setGlobalSettings(s);
}

/** Erste Ton-Taste überhaupt: Ton einschalten. Ein bewusst gewähltes „aus“ bleibt unangetastet. */
function initSoundOnFirstUse(): void {
	if (!soundSettingsLoaded() || soundSettings().soundOn !== undefined) return;
	streamDeck.logger.info("sound-key: first use → sound on");
	void saveSoundSettings({ ...soundSettings(), soundOn: true });
}

/** Nutzer sieht die Session gerade (iTerm vorne, ihr Tab aktiv) → dafür kein Ton. */
function isWatched(s: Session): boolean {
	const f = focusedTab();
	return !!f && f.front && !!s.itermUuid && f.uuid === s.itermUuid;
}

/** Ton: kurz drücken schaltet an/aus, lang drücken spielt einen Testton. Töne wählt man in den Tasten-Einstellungen. */
@action({ UUID: "de.niels-nuebel.claudedeck.sound" })
class SoundKey extends SingletonAction {
	private downAt = new Map<string, number>();

	override onWillAppear(ev: WillAppearEvent): void {
		imageCache.delete(ev.action.id);
		initSoundOnFirstUse();
		tick();
	}

	override onWillDisappear(ev: WillDisappearEvent): void {
		this.downAt.delete(ev.action.id);
		imageCache.delete(ev.action.id);
	}

	override onKeyDown(ev: KeyDownEvent): void {
		this.downAt.set(ev.action.id, Date.now());
	}

	override async onKeyUp(ev: KeyUpEvent): Promise<void> {
		const held = Date.now() - (this.downAt.get(ev.action.id) ?? Date.now());
		this.downAt.delete(ev.action.id);
		if (!soundSettingsLoaded()) return void (await ev.action.showAlert());

		if (held >= LONG_PRESS_MS) {
			const name = [soundFor("waiting"), soundFor("done")].find((n) => n !== SOUND_OFF);
			if (!name || !playSound(name)) await ev.action.showAlert();
			tick();
			return;
		}
		const on = !soundSettings().soundOn;
		streamDeck.logger.info(`sound-key: sound ${on ? "on" : "off"}`);
		await saveSoundSettings({ ...soundSettings(), soundOn: on });
	}

	/** Vorschau aus den Tasten-Einstellungen: { preview: "Glass" }. */
	override onSendToPlugin(ev: SendToPluginEvent<JsonValue, JsonObject>): void {
		const p = ev.payload;
		if (p && typeof p === "object" && !Array.isArray(p) && typeof p.preview === "string") {
			playSound(p.preview);
			tick();
		}
	}

	render(now: number): void {
		const flash = now - lastSound.at < SOUND_FLASH_MS ? lastSound.event : null;
		const svgText = renderSoundKey({ on: !!soundSettings().soundOn, flash, waiting: soundFor("waiting"), done: soundFor("done") });
		for (const a of sortedKeys(this)) void paint(a, svgText);
	}
}

const apiLog = (level: "info" | "warn", msg: string): void => void streamDeck.logger[level](msg);
const toWindow = (w?: ApiWindow | null): Window | undefined =>
	w && typeof w.utilization === "number" ? { used_percentage: w.utilization, resets_at: w.resets_at ?? undefined } : undefined;

/** Merges the usage API (complete, polled) with the statusLine mirror (live while sessions run) – newer wins. */
function usageView(): UsageView | null {
	pollApiUsage(apiLog);
	const api = getApiUsage();
	const sl = loadUsage();
	const status = getApiStatus();
	if (!api && !sl) return { updated: Date.now(), note: status };

	const slNewer = !!sl && (!api || sl.updated > api.fetched);
	const models: UsageRow[] = [
		...(api?.limits ?? [])
			.filter((l) => l.kind === "weekly_scoped" && l.scope?.model?.display_name)
			.map((l) => ({ name: l.scope!.model!.display_name!, percent: l.percent, resets_at: l.resets_at ?? undefined })),
		...([
			["Opus", api?.seven_day_opus],
			["Sonnet", api?.seven_day_sonnet],
		] as const)
			.filter(([, w]) => w && typeof w.utilization === "number")
			.map(([name, w]) => ({ name, percent: w!.utilization, resets_at: w!.resets_at ?? undefined })),
	];
	const money = (m?: { amount_minor: number; exponent: number } | null): number | null =>
		m && typeof m.amount_minor === "number" ? m.amount_minor / 10 ** (m.exponent ?? 2) : null;
	const sp = api?.spend;
	const ex = api?.extra_usage;
	const spend = sp
		? { enabled: sp.enabled !== false, used: money(sp.used), limit: money(sp.limit), percent: sp.percent ?? null, currency: sp.used?.currency ?? "EUR" }
		: ex
			? { enabled: ex.is_enabled, used: ex.used_credits ?? null, limit: ex.monthly_limit ?? null, percent: ex.utilization ?? null, currency: ex.currency ?? "EUR" }
			: null;

	return {
		session: slNewer ? sl!.five_hour : (toWindow(api?.five_hour) ?? sl?.five_hour),
		week: slNewer ? sl!.seven_day : (toWindow(api?.seven_day) ?? sl?.seven_day),
		models,
		breakdown: (api?.seven_day_breakdown?.rows ?? []).map((r) => ({ name: r.display_name, percent: r.percent })),
		spend,
		updated: Math.max(api?.fetched ?? 0, sl?.updated ?? 0),
		note: status === "ok" ? undefined : status,
	};
}

const sessionKey = new SessionKey();
const overviewKey = new OverviewKey();
const usageKey = new UsageKey();
const answerKey = new AnswerKey();
const focusKey = new FocusKey();
const modelKey = new ModelKey();
const modeKey = new ModeKey();
const effortKey = new EffortKey();
const soundKey = new SoundKey();

let blink = false;
function tick(): void {
	try {
		const now = Date.now();
		const slots = orderedSessions(now);
		lastSlots = slots;
		const played = checkSounds(
			slots.map((s) => s.session),
			isWatched,
		);
		if (played) streamDeck.logger.info(`sound: ${played} → ${soundFor(played)}`);
		sessionKey.render(slots, now, blink);
		overviewKey.render(slots, blink);
		usageKey.render(now);
		pollMenu(slots);
		answerKey.render(blink);
		focusKey.render();
		modelKey.render();
		modeKey.render();
		effortKey.render();
		soundKey.render(now);
	} catch (e) {
		streamDeck.logger.error(`tick failed: ${(e as Error).message}`);
	}
}

streamDeck.logger.setLevel("info");
streamDeck.actions.registerAction(sessionKey);
streamDeck.actions.registerAction(overviewKey);
streamDeck.actions.registerAction(usageKey);
streamDeck.actions.registerAction(answerKey);
streamDeck.actions.registerAction(focusKey);
streamDeck.actions.registerAction(modelKey);
streamDeck.actions.registerAction(modeKey);
streamDeck.actions.registerAction(effortKey);
streamDeck.actions.registerAction(soundKey);

streamDeck.settings.onDidReceiveGlobalSettings<SoundSettings>((ev) => {
	applySoundSettings(ev.settings);
	tick();
});

streamDeck.logger.info("Claude Deck 0.5.0 started");
pollApiUsage(apiLog, true);

setInterval(() => {
	blink = !blink;
	tick();
}, TICK_MS);

streamDeck
	.connect()
	.then(async () => {
		applySoundSettings(await streamDeck.settings.getGlobalSettings<SoundSettings>());
		if ([...soundKey.actions].length > 0) initSoundOnFirstUse();
		tick();
	})
	.catch((e) => streamDeck.logger.warn(`global settings: ${(e as Error).message}`));
