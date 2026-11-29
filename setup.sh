#!/bin/sh
set -e
cd "$(dirname "$0")"

# Pick a Python 3.10+ — Homebrew's first, then system python3.
PY=""
for cand in /opt/homebrew/bin/python3.12 /opt/homebrew/bin/python3.13 /opt/homebrew/bin/python3.11 /opt/homebrew/bin/python3 python3; do
  if command -v "$cand" >/dev/null 2>&1; then
    if "$cand" -c 'import sys; raise SystemExit(0 if sys.version_info >= (3, 10) else 1)' 2>/dev/null; then
      PY="$cand"
      break
    fi
  fi
done
if [ -z "$PY" ]; then
  echo "No Python 3.10+ found. Run: brew install python@3.12"
  echo "Then run ./setup.sh again."
  exit 1
fi
echo "Using Python: $PY ($("$PY" --version))"

echo "--- backend ---"
"$PY" -m venv backend/.venv
backend/.venv/bin/pip install -q --upgrade pip
backend/.venv/bin/pip install -q fastapi "uvicorn[standard]" asyncpg "pydantic>=2" python-dotenv

echo "--- frontend ---"
cd frontend
npm install --no-audit --no-fund
cd ..

echo "Setup done. Run ./start.sh"
