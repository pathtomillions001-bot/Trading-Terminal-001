#!/bin/sh
# Portable run from this folder (external drive is fine). Uses ./node/bin/node when present,
# otherwise the node installed on this computer. Ctrl+C stops the terminal.
cd "$(dirname "$0")" || exit 1

if [ -x ./node/bin/node ]; then
  NODE=./node/bin/node
elif command -v node >/dev/null 2>&1; then
  NODE=node
else
  echo "Node.js was not found. Install Node 22 LTS from https://nodejs.org"
  echo "…or unpack the official Node tarball with a bin/node into a ./node folder here."
  exit 1
fi

if [ ! -d node_modules/ws ]; then
  echo "First run from this folder: installing packages, one moment…"
  if [ -x ./node/bin/npm ]; then ./node/bin/npm install; else npm install; fi || exit 1
fi

( sleep 1
  if command -v xdg-open >/dev/null 2>&1; then xdg-open http://localhost:4700 >/dev/null 2>&1; fi
  if command -v open >/dev/null 2>&1; then open http://localhost:4700 >/dev/null 2>&1; fi
) &

echo "Trading Terminal is running at http://localhost:4700 — Ctrl+C stops it."
exec "$NODE" --disable-warning=ExperimentalWarning src/index.js
