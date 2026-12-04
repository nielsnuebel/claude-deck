# Claude Deck

Stream-Deck-Plugin (XL & Co.): jede laufende Claude-Code-Session als Taste – in iTerm-Tab-Reihenfolge, farbcodiert – plus Usage-Limits.

| Taste | Zeigt | Drücken |
|---|---|---|
| **Claude Session** (mehrfach platzieren) | 🟢 BEREIT · 🔵 ARBEITET · 🟠 WARTET (blinkt), Projektname, Zeit im Status, Tab-Nr., Kontext-Balken (rot ab 80 %) | springt in den iTerm-Tab |
| **Claude Antwort** (4–5× in eine Reihe) | Optionen der wartenden Session (Plan-Freigabe, Rückfrage, Berechtigung): Taste 1 = Option 1 usw. | wählt die Option direkt im Tab · rot umrandet („nicht mehr fragen“, Auto-Modus) nur per **langem Druck** · grau („im Tab tippen“) öffnet den Tab |
| **Claude Aktiver Tab** | Projekt, Modell, Modus (und Effort, falls Claude Code ihn meldet) der Session im vorderen iTerm-Tab | holt den Tab nach vorn |
| **Claude Modell** (pro Modell eine Taste, Auswahl in den Tasten-Einstellungen) | Modellname, grün = aktiv im vorderen Tab | tippt `/model …` – nur wenn die Session bereit und die Eingabe leer ist |
| **Claude Modus** (pro Modus eine Taste) | Normal · Edits · Plan · Auto · Bypass, gefüllt = aktiv | schaltet per Shift+Tab um und prüft die Fußzeile – nur wenn die Session bereit ist; Auto/Bypass nur per **langem Druck** |
| **Claude Effort** | gewählte Stufe (low · medium · high · xhigh · max · auto) und die aktive der Session im vorderen Tab | **kurz** blättert durch die Stufen, **lang** setzt die gewählte (`/effort …`) – nur wenn die Session bereit und die Eingabe leer ist; nach 6 s ohne Druck springt die Anzeige zurück auf die aktive Stufe |
| **Claude Ton** | Lautsprecher: grün = an, grau = aus; leuchtet kurz auf, wenn ein Ton kam | **kurz** schaltet den Ton an/aus, **lang** spielt einen Testton. macOS-Systemton, wenn eine Session wartet (Standard: Glass) oder fertig ist (Standard: Tink), beides in den Tasten-Einstellungen wählbar. Kein Ton für die Session, die du gerade im vorderen iTerm-Tab vor dir hast |
| **Claude Übersicht** | Anzahl wartet / arbeitet / bereit, blinkt bei „wartet" | springt zur Session, die dich braucht |
| **Claude Usage** | Sitzung/Woche · Woche je Modell · Woche genutzt (Claude Code/Chats/Cowork) · Extra | blättert durch die 4 Ansichten – jede Usage-Taste merkt sich ihre eigene Ansicht, z. B. 4 Tasten nebeneinander mit je einer Ansicht |

Session-Tasten werden nach Position (Zeile, Spalte) befüllt: die erste Taste bekommt den ersten iTerm-Tab usw.

## Installation

Voraussetzungen: macOS ≥ 12, Stream Deck ≥ 7.1, Node ≥ 20 (Homebrew empfohlen), iTerm2, Claude Code.

```bash
git clone https://github.com/nielsnuebel/claude-deck.git
cd claude-deck
npm ci
npm run build
./install.sh
```

`install.sh` kopiert die Hook- und Statusline-Bridge nach `~/.claude-deck/bin`, trägt Hooks und statusLine in `~/.claude/settings.json` ein (vorher wird ein Backup angelegt) und verlinkt das Plugin in den Stream-Deck-Plugin-Ordner. Danach laufende Claude-Code-Sessions neu starten. Beim ersten Mal fragt macOS, ob Stream Deck iTerm steuern darf.

## Funktionsweise

```
Claude Code ──hooks──────► ~/.claude-deck/sessions/<id>.json     (state, cwd, ITERM_SESSION_ID, pid)
            ──statusLine─► ~/.claude-deck/sessions/<id>.sl.json  (Kontext %)
                         └► ~/.claude-deck/usage.json            (rate_limits 5h / 7d)
Stream-Deck-Plugin ◄── liest alle 500 ms, iTerm-Tabs per JXA (osascript)
```

| Hook | Status |
|---|---|
| SessionStart, Stop, Notification `idle_prompt` | bereit |
| UserPromptSubmit, PostToolUse, PreCompact | arbeitet |
| Notification `permission_prompt` / `elicitation_dialog` | wartet |
| SessionEnd | Taste wird frei |

Tote Sessions (Prozess weg, z. B. Tab geschlossen) räumt das Plugin selbst auf.

**Statusline:** `rate_limits` liefert Claude Code nur an die statusLine. Deine bisherige statusLine bleibt erhalten – sie wird von `statusline.mjs` verkettet aufgerufen (`~/.claude-deck/config.json → chain`). Usage-Werte gibt es nur bei Pro/Max-Login und aktualisieren sich, solange eine Session läuft.

## Entwicklung

```bash
npm install
npm run watch            # baut bei Änderungen neu
streamdeck restart de.niels-nuebel.claudedeck   # npm i -g @elgato/cli
npm run validate
npm run pack             # → dist/de.niels-nuebel.claudedeck.streamDeckPlugin
```

Debug: Logs in `de.niels-nuebel.claudedeck.sdPlugin/logs/`, Hook-Daten in `~/.claude-deck/sessions/`.

Antwort-Tasten lesen den sichtbaren Inhalt des iTerm-Tabs der am längsten wartenden Session und erkennen das Menü am Auswahl-Cursor (❯). Vor jedem Tastendruck wird geprüft, ob genau dieses Menü noch angezeigt wird; erst dann wird die Ziffer in den Tab getippt.

## Bekannte Grenzen

- Nach einer Freigabe bleibt eine Session auf „wartet", bis das Tool fertig ist (Claude Code kennt kein „Freigabe erteilt"-Event).
- Sessions außerhalb von iTerm erscheinen hinten; Drücken holt nur die Terminal-App nach vorn.

## Datenschutz

Alles läuft lokal auf deinem Mac. Die einzige Ausnahme ist die Usage-Taste:

- **Usage:** Das Plugin liest den Claude-Code-Login (OAuth-Token) aus dem macOS-Schlüsselbund (Eintrag `Claude Code-credentials`, Fallback `~/.claude/.credentials.json`). Damit fragt es alle 3 Minuten `https://api.anthropic.com/api/oauth/usage` ab, denselben nicht offiziell dokumentierten Endpunkt, den `/usage` in Claude Code nutzt. Der Token wird nur gelesen, nie erneuert und nirgends gespeichert.
- **Antwort-, Modell-, Modus- und Effort-Tasten** lesen den sichtbaren Inhalt des iTerm-Tabs per JXA (osascript) und tippen in den Tab. Nichts davon verlässt den Rechner.
- **Hook-Daten** (Status, Arbeitsverzeichnis, Transcript-Pfad, Modell, Kontext %) liegen unter `~/.claude-deck/`.

## Entfernen

```bash
./uninstall.sh
```

## Lizenz

[MIT](LICENSE) © Niels Nübel

Inoffizielles Community-Projekt, nicht mit Anthropic oder Elgato verbunden. „Claude“ ist eine Marke von Anthropic, „Stream Deck“ eine Marke von Elgato.
