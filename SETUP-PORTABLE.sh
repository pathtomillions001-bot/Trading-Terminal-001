#!/bin/sh
# One-time setup on this drive. Safe to run again. Afterwards just use START-TERMINAL.sh.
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

echo "Installing the terminal's packages…"
if [ -x ./node/bin/npm ]; then ./node/bin/npm install; else npm install; fi || exit 1
mkdir -p data

echo
echo "Note: MT5 auto-trading needs Windows — the official MetaTrader5 Python package only"
echo "talks to an MT5 terminal on the same Windows computer. On Windows, run SETUP-PORTABLE.bat"
echo "instead; it also installs that Python package. The terminal itself runs fine here."
echo
echo "Setup finished. Run START-TERMINAL.sh, then open the MT5 panel (bolt icon, left side)."
