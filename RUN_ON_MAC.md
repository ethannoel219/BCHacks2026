# Run Rerouted on your Mac

This copy already has the env files in place (`backend/.env` and
`frontend/.env.local`). Do not commit those files — they are git-ignored
and contain the Supabase / MapTiler keys from the PDF.

## 1. One-time setup

Open Terminal, then:

```sh
cd ~/Downloads/BCHacks2026-main
./setup.sh
```

That installs the backend Python packages and the frontend packages.
It picks a Python 3.12+ if Homebrew has one, otherwise it uses `python3`
and will tell you if that Python is too old — in that case run
`brew install python@3.12` and run `./setup.sh` again.

## 2. Start it

```sh
cd ~/Downloads/BCHacks2026-main
./start.sh
```

Leave that Terminal window open. It starts the backend on
http://localhost:8000 and the frontend on http://localhost:3000.

## 3. Open it

Open http://localhost:3000 in Chrome.

Backend docs: http://localhost:8000/docs

Stop with Ctrl-C in the Terminal window.

## If the map loads but no roads show

Check the backend is still running in Terminal, then open
http://localhost:8000/docs — if that loads, the backend is up.
The frontend talks to it at http://localhost:8000.
