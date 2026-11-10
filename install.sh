#!/usr/bin/env bash
# Claude Deck – Installation (macOS)
#  1. kopiert Hook- + Statusline-Bridge nach ~/.claude-deck/bin
#  2. trägt Hooks + statusLine in ~/.claude/settings.json ein (Backup, bestehende Statusline bleibt verkettet)
#  3. verlinkt das Plugin in den Stream-Deck-Plugin-Ordner und startet Stream Deck neu
set -euo pipefail

HERE="$(cd "$(dirname "$0")" && pwd)"
DECK="$HOME/.claude-deck"
PLUGIN_ID="de.niels-nuebel.claudedeck"
SD_PLUGINS="$HOME/Library/Application Support/com.elgato.StreamDeck/Plugins"

# Node für die Hooks: Homebrew bevorzugt (stabiler Pfad als nvm-Versionsordner)
NODE=""
for c in /opt/homebrew/bin/node /usr/local/bin/node "$(command -v node 2>/dev/null || true)"; do
	[ -n "$c" ] && [ -x "$c" ] && { NODE="$c"; break; }
done
[ -z "$NODE" ] && { echo "✗ node nicht gefunden (brew install node)"; exit 1; }
case "$NODE" in *"/.nvm/"*) echo "⚠ node kommt aus nvm ($NODE) – nach nvm-Updates install.sh erneut ausführen." ;; esac

[ -f "$HERE/$PLUGIN_ID.sdPlugin/bin/plugin.js" ] || { echo "✗ Plugin nicht gebaut – erst 'npm install && npm run build'"; exit 1; }

echo "→ Bridge nach $DECK/bin"
mkdir -p "$DECK/bin" "$DECK/sessions"
cp "$HERE/bridge/hook.mjs" "$HERE/bridge/statusline.mjs" "$DECK/bin/"

echo "→ Claude-Code-Settings"
"$NODE" "$HERE/bridge/settings.mjs" install "$NODE"

echo "→ Stream-Deck-Plugin verlinken"
mkdir -p "$SD_PLUGINS"
rm -rf "$SD_PLUGINS/$PLUGIN_ID.sdPlugin"
ln -s "$HERE/$PLUGIN_ID.sdPlugin" "$SD_PLUGINS/$PLUGIN_ID.sdPlugin"

echo "→ Stream Deck neu starten"
osascript -e 'quit app "Elgato Stream Deck"' >/dev/null 2>&1 || true
sleep 2
open -a "Elgato Stream Deck" || echo "⚠ Stream Deck bitte manuell starten"

cat <<'EOF'

✓ Fertig.
  • Laufende Claude-Code-Sessions einmal neu starten (Hooks werden beim Start geladen).
  • In Stream Deck: Kategorie „Claude Deck" → „Claude Session" mehrfach auf das XL ziehen,
    dazu „Claude Übersicht" und „Claude Usage".
  • Beim ersten Mal fragt macOS: „Stream Deck möchte iTerm steuern" → Erlauben.
EOF
