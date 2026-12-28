#!/usr/bin/env bash
# Fetches NJ Transit's timetable as last published, so that a new one can be compared with it.
# Usage: GH_TOKEN=... GITHUB_REPOSITORY=... scripts/last-timetable.sh <folder>
# If there is no such folder afterwards, nothing was ever published, and there is nothing to compare with.
# Fails if something was published but its timetable cannot be had: a timetable that was refused as too small would
# otherwise be accepted as soon as the last good one is no longer kept.
set -euo pipefail
actions="repos/$GITHUB_REPOSITORY/actions"
# Newest first. A version published while NJ Transit was off has no timetable, so look further back.
runs=$(gh api "$actions/workflows/pages.yml/runs?branch=main&status=success&per_page=100" --jq '.workflow_runs[].id')
if [ -z "$runs" ]; then echo "::warning::Nothing was published before, so there is nothing to compare with."; exit 0; fi
kept=$(gh api "$actions/artifacts?name=timetable&per_page=100" --jq '.artifacts[] | select(.expired | not) | .workflow_run.id')
last=$(grep -m1 -xF -f <(echo "${kept:-none}") <<< "$runs") || {
  echo "::error::No timetable of a published version is kept, so there is nothing to compare with. Look at the new one, then run Publish web app by hand with accept_smaller_timetable ticked."
  exit 1
}
gh run download "$last" --repo "$GITHUB_REPOSITORY" --name timetable --dir "$1"
# The build compares itself with these numbers.
mkdir -p packages/data/dist-built
cp "$1/njt-stats.json" packages/data/dist-built/
