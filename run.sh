#!/usr/bin/env bash
# Resolute — build the UI if needed, then serve UI + API on one port.
#   ./run.sh            → http://127.0.0.1:8490
#   ./run.sh dev        → API on :8490, hot-reloading UI on http://127.0.0.1:5173
set -euo pipefail
cd "$(dirname "$0")"
export PATH="/opt/homebrew/bin:$HOME/.local/bin:$PATH"
PORT="${PORT:-8490}"

(cd backend && uv sync -q)
(cd frontend && [ -d node_modules ] || npm install --silent)

if [ "${1:-}" = "dev" ]; then
  (cd backend && uv run uvicorn app.main:app --reload --port "$PORT") &
  sed -i '' "s#http://127.0.0.1:[0-9]*#http://127.0.0.1:$PORT#" frontend/vite.config.ts
  cd frontend && exec npm run dev
fi

(cd frontend && npm run build --silent)
cd backend && exec uv run uvicorn app.main:app --host 127.0.0.1 --port "$PORT"
