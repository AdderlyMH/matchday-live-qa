#!/bin/sh
# "Pacts are stale" (ADR 0013, phase 5B). Every CI job that runs consumer pact
# tests runs this right after them: each platform's tests rewrite their own
# files in contracts/pacts, so the checkout must be unchanged. A difference
# means a pact in git is not what the tests produce (the consumer changed and
# the pact was not committed, or the tests are not deterministic), or a job
# wrote a file that is not its own.
#
# usage: sh contracts/check-pacts-fresh.sh "<the command that rewrites this job's pacts>"
# Locally (PowerShell or any shell): git status --short contracts/pacts
set -u
regenerate="${1:-the consumer pact tests}"
cd "$(git rev-parse --show-toplevel)" || exit 1

changed="$(git status --porcelain --untracked-files=all -- contracts/pacts)"
if [ -z "$changed" ]; then
  echo "contracts/pacts: the committed pacts are what the tests wrote."
  exit 0
fi

echo "$changed"
git --no-pager diff --stat -- contracts/pacts
git --no-pager diff -- contracts/pacts | head -n 300
echo "::error title=pacts are stale::contracts/pacts differs from what the consumer tests wrote. Run $regenerate and commit contracts/pacts."
exit 1
