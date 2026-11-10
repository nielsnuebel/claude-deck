// Erkennt Claude Codes nummerierte Auswahlmenüs (Plan-Freigabe, Rückfragen, Berechtigungen)
// im sichtbaren iTerm-Inhalt einer wartenden Session.

export type OptionKind = "answer" | "freetext" | "persistent";

export interface MenuOption {
	n: number;
	label: string;
	kind: OptionKind;
	selected: boolean;
}

export interface Menu {
	question?: string;
	options: MenuOption[];
}

/** Zeile einer Option: optionaler Cursor (❯ › > ▶), Nummer, Punkt, Text. */
const OPTION_RE = /^\s*(?:[│|]\s*)?([❯›>▶➜])?\s*(\d{1,2})\.\s+(.+?)\s*(?:[│|])?\s*$/u;

/** Freitext-Optionen: hier muss getippt werden → Taste fokussiert nur den Tab. */
const FREETEXT_RE = /tell claude|type something|something else|other\b|chat about this|no, and tell|eigene antwort|sonstig|andere/i;

/** Optionen mit Dauerwirkung → nur per langem Druck. */
const PERSISTENT_RE = /don'?t ask again|do not ask again|always allow|allow all|for this session|auto[- ]?(accept|mode)|bypass|nicht (mehr|erneut) fragen|immer erlauben/i;

function classify(label: string): OptionKind {
	if (FREETEXT_RE.test(label)) return "freetext";
	if (PERSISTENT_RE.test(label)) return "persistent";
	return "answer";
}

function cleanLabel(raw: string): string {
	return raw
		.replace(/\s{2,}.*$/, "") // rechtsbündige Zusätze (Shortcuts) abschneiden
		.replace(/\s*\((?:shift\+tab|esc|ctrl\+\w|tab)\)\s*$/i, "")
		.trim();
}

/**
 * Sucht das letzte zusammenhängende Menü (1., 2., 3. … fortlaufend) im Text.
 * Ein Menü gilt nur, wenn eine Zeile den Auswahl-Cursor trägt – so werden normale
 * nummerierte Listen in Claudes Antworten ignoriert.
 */
export function parseMenu(screen: string): Menu | null {
	const lines = screen.replace(/\r/g, "").split("\n");

	let best: { start: number; options: MenuOption[] } | null = null;
	let cur: { start: number; options: MenuOption[]; hasCursor: boolean } | null = null;

	const close = (): void => {
		if (cur && cur.options.length >= 2 && cur.hasCursor) best = { start: cur.start, options: cur.options };
		cur = null;
	};

	for (let i = 0; i < lines.length; i++) {
		const m = OPTION_RE.exec(lines[i]);
		if (m) {
			const n = Number(m[2]);
			const opt: MenuOption = { n, label: cleanLabel(m[3]), kind: classify(m[3]), selected: !!m[1] };
			if (n === 1) {
				close();
				cur = { start: i, options: [opt], hasCursor: !!m[1] };
			} else if (cur && n === cur.options.length + 1) {
				cur.options.push(opt);
				cur.hasCursor ||= !!m[1];
			} else {
				close();
			}
			continue;
		}
		// Fortsetzungs- oder Hinweiszeilen (eingerückt, leer) beenden ein Menü nicht.
		if (cur && (lines[i].trim() === "" || /^\s{3,}\S/.test(lines[i]))) continue;
		close();
	}
	close();

	if (!best) return null;
	const found = best as { start: number; options: MenuOption[] };

	// Frage: letzte nicht-leere Textzeile über dem Menü (ohne Rahmenzeichen).
	let question: string | undefined;
	for (let i = found.start - 1; i >= Math.max(0, found.start - 6); i--) {
		const t = lines[i].replace(/[│╭╮╰╯─━┃]/g, "").trim();
		if (t && !/^[-=_·•]+$/.test(t)) {
			question = t;
			break;
		}
	}

	return { question, options: found.options.slice(0, 9) };
}
