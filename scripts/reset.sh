#!/usr/bin/env bash
# Resets the stack to scenario-1 state: clears the backend inbox, routes
# the middleware straight to the backend (bypassing Presidio), and sets
# the attachment policy back to "warn".
#
# The Rampart ON/OFF state lives entirely in the browser tab's state, so
# this script can't touch it - reload the demo page after running this to
# get a clean scenario 1 (Rampart defaults to OFF on load).
set -euo pipefail

GATEWAY_URL="${GATEWAY_URL:-http://localhost:8081}"
BACKEND_URL="${BACKEND_URL:-http://localhost:8085}"

echo "Routing middleware straight to the backend (bypassing Presidio)..."
curl -sf -X POST "${GATEWAY_URL}/middleware" -H "Content-Type: application/json" -d '{"middleware":"off"}' >/dev/null || echo "  (privacy-gateway not reachable, skipping)"

echo "Resetting attachment policy to 'warn'..."
curl -sf -X POST "${GATEWAY_URL}/policy" -H "Content-Type: application/json" -d '{"policy":"warn"}' >/dev/null || echo "  (privacy-gateway not reachable, skipping)"

echo "Clearing backend-api inbox..."
curl -sf -X DELETE "${BACKEND_URL}/submissions" >/dev/null || echo "  (backend-api not reachable, skipping)"

echo "Done. Reload the demo page at http://localhost:8080 to clear Rampart's ON/OFF state too."
