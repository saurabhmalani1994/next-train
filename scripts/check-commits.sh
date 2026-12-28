#!/bin/sh
# Fails if any commit in the given range (default: all of HEAD) has an identity other than the
# project's, or a message that credits another author or a tool, or links to a conversation.
# Usage: scripts/check-commits.sh [range]
#        scripts/check-commits.sh --message <file>   used by the commit hook, on the message being written
# Exit code: 0 clean, 1 findings, 2 could not check (an unreadable or empty range).
# The forbidden texts are in messages.txt. The folder RULES (default: scripts/private), if there is one, adds more.
# release-check.ts reads the same files.
here=$(cd "$(dirname "$0")" && pwd)
identity='^(saurabhmalani1994 <([0-9]+\+)?saurabhmalani1994@users\.noreply\.github\.com>|GitHub <noreply@github\.com>)$'
rules=${RULES:-$here/private}
[ -n "${RULES:-}" ] || [ -d "$rules" ] || rules=
for file in "$here/messages.txt" ${rules:+"$rules/attribution.txt"}; do
  # An empty line would match everything, and a missing file nothing.
  [ -s "$file" ] && ! grep -q '^$' "$file" || { echo "$file is missing or has an empty line." >&2; exit 2; }
done
# Reads a message.
forbidden() { grep -qiE -f "$here/messages.txt" ${rules:+-f "$rules/attribution.txt"}; }

if [ "${1:-}" = --message ]; then
  [ -r "${2:-}" ] || { echo "Cannot read the message." >&2; exit 2; }
  bad=0
  # An editor shows comments, such as the branch name, and with -v the changes. Git leaves both out of the commit.
  # Without an editor (git commit -m), which git tells hooks with GIT_EDITOR=:, it keeps every line, and so
  # it does with some settings.
  message() {
    case "${GIT_EDITOR:-},$(git config commit.cleanup)" in
      :,* | *,whitespace | *,verbatim) cat "$1" ;;
      *) awk '/^. -+ >8 -+$/ { cut = $0; next } cut != "" { if (/^. Do not modify or remove the line above/) exit; print cut; cut = "" } { print } END { if (cut != "" && !/^. Do not modify/) print cut }' "$1" | git stripspace --strip-comments ;;
    esac
  }
  if message "$2" | forbidden; then
    echo "The commit message has a forbidden text." >&2; bad=1
  fi
  for who in GIT_AUTHOR_IDENT GIT_COMMITTER_IDENT; do
    git var "$who" | sed 's/ [0-9]* [+-][0-9]*$//' | grep -qE "$identity" || {
      echo "$who is not the project identity. It is set with git config user.name and user.email." >&2; bad=1; }
  done
  exit $bad
fi

range=${1:-HEAD}
commits=$(git rev-list "$range" --) || { echo "Cannot read commit range: $range" >&2; exit 2; }
[ -n "$commits" ] || { echo "No commits in $range. Is it the right way round?" >&2; exit 2; }
bad=0
# Prints hashes only: in a public log, a wrong name or email would be published again.
for commit in $commits; do
  short=$(git rev-parse --short "$commit")
  for field in author:'%an <%ae>' committer:'%cn <%ce>'; do
    git log -1 --format="${field#*:}" "$commit" -- | grep -qE "$identity" || { echo "$short: ${field%%:*} is not the project identity"; bad=1; }
  done
  if git log -1 --format=%B "$commit" -- | forbidden; then echo "$short: forbidden text in the message"; bad=1; fi
done
[ $bad = 0 ] && echo "Commits are clean ($(echo "$commits" | wc -l | tr -d ' ') checked)."
exit $bad
