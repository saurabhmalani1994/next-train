#!/bin/sh
# The one production build of the web app, used by CI, Pages and the browser tests.
# Usage: [WORKER_URL=https://...] [NJ_TRANSIT=on|off] [MUNI=on|off] scripts/build-web.sh <output folder>
# NJ_TRANSIT=on fails without NJ Transit's complete timetable, off fails if anything of it is in the build. Without
# the setting, a build has NJ Transit if its timetable was built here. Publishing always sets it.
# MUNI=on|off does the same for Muni in San Francisco.
# Builds, then checks what came out. Changes nothing in the working tree.
set -eu
[ $# -eq 1 ] || { echo "Usage: scripts/build-web.sh <output folder>" >&2; exit 2; }
mkdir -p "$1"
out=$(cd "$1" && pwd)
# The folder is emptied first, so only accept a new one or an earlier build.
[ -z "$(ls -A "$out")" ] || [ -f "$out/sw.js" ] || { echo "$out has other files in it." >&2; exit 2; }
cd "$(dirname "$0")/.."
[ -f packages/web/package.json ] || { echo "packages/web is not here yet." >&2; exit 2; }

WORKER_URL=${WORKER_URL:-}
if [ -n "$WORKER_URL" ]; then
  # printf adds no newline, so a value with several lines cannot pass on its first line alone.
  [ "$(printf %s "$WORKER_URL" | tr -d 'a-zA-Z0-9.-' )" = "://" ] && printf %s "$WORKER_URL" | grep -qE '^https://[A-Za-z0-9.-]+$' || {
    echo "WORKER_URL must look like https://name.account.workers.dev, without a path or final slash." >&2; exit 2; }
else
  echo "WORKER_URL is not set: PATH and Singapore will say they are not connected yet."
fi

case "${NJ_TRANSIT:-}" in
  on)
    node scripts/check-data.ts --built || { echo "NJ_TRANSIT=on needs NJ Transit's complete timetable." >&2; exit 1; }
    REQUIRE_NJT=1; export REQUIRE_NJT ;;
  off | "") ;;
  *) echo "NJ_TRANSIT must be on or off, not $NJ_TRANSIT." >&2; exit 2 ;;
esac

case "${MUNI:-}" in
  on)
    # Whether it ends soon was said before, on GitHub.
    env -u GITHUB_ACTIONS -u GITHUB_STEP_SUMMARY node scripts/check-bayarea.ts muni || { echo "MUNI=on needs Muni's timetable. Run: npm run build -w @train-time/bayarea -- --only=muni" >&2; exit 1; } ;;
  off | "") ;;
  *) echo "MUNI must be on or off, not $MUNI." >&2; exit 2 ;;
esac

# Only the Android app looks elsewhere for timetables.
env -u NODE_ENV -u VITE_SITE_URL VITE_WORKER_URL="$WORKER_URL" npm run build -w @train-time/web -- --outDir "$out" --emptyOutDir
node scripts/check-dist.ts "$out"
