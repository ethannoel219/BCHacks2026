#!/bin/sh
cd "$(dirname "$0")"
trap 'kill $BACKEND_PID 2>/dev/null; exit 0' INT TERM
echo "Starting backend on http://localhost:8000 ..."
(cd backend && ./.venv/bin/uvicorn app.main:app --host 127.0.0.1 --port 8000) &
BACKEND_PID=$!
sleep 3
echo "Starting frontend on http://localhost:3000 ..."
echo "Open http://localhost:3000 in Chrome. Ctrl-C to stop both."
(cd frontend && npm run dev -- -p 3000)
kill $BACKEND_PID 2>/dev/null
