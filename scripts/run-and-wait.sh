#!/bin/sh
# Starts a workflow by hand on main, waits for that run, and fails unless it succeeds.
# Usage: GH_TOKEN=... GITHUB_REPOSITORY=owner/name scripts/run-and-wait.sh <workflow file> <commit>
set -eu
workflow=$1 commit=$2
api="repos/$GITHUB_REPOSITORY/actions"
pause=${PAUSE:-15}
newest() { gh api "$api/workflows/$workflow/runs?event=workflow_dispatch&branch=main&per_page=1" --jq '.workflow_runs[0] | "\(.id // 0) \(.head_sha // "none")"'; }

before=$(newest); before=${before%% *}
gh api --method POST "$api/workflows/$workflow/dispatches" -f ref=main
run=0 tries=0
while [ "$run" -le "$before" ]; do
  tries=$((tries + 1)); [ $tries -le 20 ] || { echo "::error::$workflow did not start."; exit 1; }
  sleep "$pause"
  found=$(newest); run=${found%% *}
done
# If main has moved meanwhile, this run says nothing about our commit.
[ "${found#* }" = "$commit" ] || { echo "::error::$workflow ran on ${found#* }, not on $commit."; exit 1; }

# Up to 35 minutes: publishing may take 20 to build and 10 to deploy.
tries=0
while :; do
  state=$(gh api "$api/runs/$run" --jq '"\(.status) \(.conclusion)"')
  case "$state" in
    "completed success") echo "$workflow succeeded (run $run)."; exit 0 ;;
    completed*) echo "::error::$workflow ended with ${state#completed } (run $run)."; exit 1 ;;
  esac
  tries=$((tries + 1)); [ $tries -le 140 ] || { echo "::error::$workflow did not finish (run $run)."; exit 1; }
  sleep "$pause"
done
