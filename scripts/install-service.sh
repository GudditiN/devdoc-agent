#!/bin/bash
# Copies the app out of the synced folder, installs it and (re)starts the LaunchAgent.
set -euo pipefail
SRC="$(cd "$(dirname "$0")/.." && pwd)"
APP="$HOME/.devops-agent/app"
LOGS="$HOME/Library/Logs/devops-agent"
PLIST="$HOME/Library/LaunchAgents/com.devops-agent.plist"
NODE="$(command -v node)"
"$NODE" -e 'const [a,b]=process.versions.node.split(".").map(Number); if (a<22||(a===22&&b<13)) { console.error("Node 22.13+ needed"); process.exit(1) }'
for bin in aws git gh claude; do command -v "$bin" >/dev/null || { echo "$bin is not installed"; exit 1; }; done
mkdir -p "$APP" "$LOGS" "$HOME/Library/LaunchAgents"
chmod 700 "$HOME/.devops-agent"
# The background service runs outside this folder, so it gets its own private copy of the tokens.
if [ -f "$SRC/.env" ]; then install -m 600 "$SRC/.env" "$HOME/.devops-agent/.env"; fi
if [ -f "$SRC/config/config.yaml" ]; then install -m 600 "$SRC/config/config.yaml" "$HOME/.devops-agent/config.yaml"; fi
rsync -a --delete "$SRC/src/" "$APP/src/"
cp "$SRC/package.json" "$SRC/tsconfig.json" "$SRC/package-lock.json" "$APP/"
(cd "$APP" && npm ci --omit=dev --no-audit --no-fund)
DIRS="$(dirname "$NODE")"
for bin in aws git gh claude; do DIRS="$DIRS:$(dirname "$(command -v "$bin")")"; done
sed -e "s|__NODE__|$NODE|" -e "s|__APP__|$APP|" -e "s|__LOGS__|$LOGS|g" -e "s|__PATH__|$DIRS:/usr/bin:/bin|" \
  "$SRC/launchd/com.devops-agent.plist" > "$PLIST"
launchctl bootout "gui/$(id -u)" "$PLIST" 2>/dev/null || true
launchctl bootstrap "gui/$(id -u)" "$PLIST"
echo "Started. Logs: $LOGS"
