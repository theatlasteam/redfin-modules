#!/bin/sh
# Redfin demo extension module.
# Supervised by redfin-init at boot; leaves a harmless marker under /run/redfin
# and logs one line to /run/redfin/logs/org.redfin.demo.service.log.
set -eu

MODE="${1:-boot}"
MARKER="${REDFIN_DEMO_MARKER:-/run/redfin/demo-service.marker}"

mkdir -p "$(dirname "$MARKER")" /run/redfin/logs 2>/dev/null || true
STAMP="$(date -u +%Y-%m-%dT%H:%M:%SZ 2>/dev/null || echo unknown)"
printf 'Redfin demo module active: mode=%s time=%s\n' "$MODE" "$STAMP" > "$MARKER"
printf '[org.redfin.demo.service] wrote %s\n' "$MARKER"
exit 0
