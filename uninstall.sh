#!/usr/bin/env bash
# Claude Deck – Deinstallation: Hooks/statusLine raus (vorherige Statusline wird wiederhergestellt), Plugin-Link entfernen.
set -euo pipefail

HERE="$(cd "$(dirname "$0")" && pwd)"
PLUGIN_ID="de.niels-nuebel.claudedeck"
SD_PLUGINS="$HOME/Library/Application Support/com.elgato.StreamDeck/Plugins"
NODE="$(command -v node || echo /opt/homebrew/bin/node)"

"$NODE" "$HERE/bridge/settings.mjs" uninstall
rm -rf "$SD_PLUGINS/$PLUGIN_ID.sdPlugin"
rm -rf "$HOME/.claude-deck/bin" "$HOME/.claude-deck/sessions" "$HOME/.claude-deck/usage.json"

osascript -e 'quit app "Elgato Stream Deck"' >/dev/null 2>&1 || true
sleep 2
open -a "Elgato Stream Deck" || true
echo "✓ Claude Deck entfernt (Backups von settings.json liegen in ~/.claude/)."
