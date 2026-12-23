#!/usr/bin/env bash
# Emit CI job selections for the merge tree checked out by actions/checkout.
set -euo pipefail

# A failed diff must fail the changes job rather than select a smaller suite.
changed() {
  local status
  git diff --no-renames --quiet "$BASE" HEAD "$@" && return 1
  status=$?
  if [[ $status == 1 ]]; then return 0; fi
  exit "$status"
}

tier=full
code=true
if [[ ${EVENT:-} == pull_request && ${TARGET:-} == develop ]]; then
  tier=pull-request
  if git cat-file -e "$BASE^{commit}" 2>/dev/null; then
    if ! changed -- . ':(exclude)apps/docs/**'; then
      code=false
    fi
  fi
elif [[ ${EVENT:-} == push && ${REF:-} == refs/heads/develop ]]; then
  tier=post-merge
fi
printf 'tier=%s\ncode=%s\n' "$tier" "$code"
