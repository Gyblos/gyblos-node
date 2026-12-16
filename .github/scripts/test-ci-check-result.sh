#!/usr/bin/env bash
set -euo pipefail
here=$(cd "$(dirname "$0")" && pwd)
check="$here/ci-check-result.sh"
root=$(cd "$here/../.." && pwd)
failed=0

expect() {
  local wanted="$1" event="$2" ref="$3" tier="$4" code="$5" full="$6"
  local windows="$7" results="$8" what="$9"
  local status=0
  TIER="$tier" EVENT="$event" REF="$ref" CODE="$code" FULL="$full" \
    WINDOWS="$windows" RESULTS="$results" bash "$check" >/dev/null 2>&1 || status=$?
  local want=0
  [[ "$wanted" == pass ]] || want=1
  if [[ "$status" != "$want" ]]; then
    printf 'ci-check-result: expected %s, got exit %s for %s\n' "$wanted" "$status" "$what" >&2
    failed=1
  fi
}

if ! grep -q 'run: bash .github/scripts/ci-check-result.sh' "$root/.github/workflows/ci.yml"; then
  echo "ci-check-result: the check job does not run this script" >&2
  failed=1
fi

expect pass pull_request refs/pull/1/merge pull-request true false skipped \
  "success success success success success success skipped" \
  "a pull request without the Windows path"
expect pass pull_request refs/pull/1/merge pull-request true true success \
  "success success success success success success success" \
  "a pull request that ran the Windows path"
expect pass push refs/heads/main full true true success \
  "success success success success success success success" \
  "a push to main that ran the Windows path"
expect pass pull_request refs/pull/1/merge pull-request false false skipped \
  "success success success skipped success skipped skipped" \
  "a docs-site-only pull request"
expect pass pull_request refs/pull/1/merge full false false skipped \
  "success success success skipped success skipped skipped" \
  "a docs-site-only pull request into main"
expect pass push refs/heads/develop post-merge true false skipped \
  "success success success skipped success skipped skipped" \
  "a push to develop"

expect fail pull_request refs/pull/1/merge post-merge true false skipped \
  "success success success skipped success skipped skipped" \
  "the post-merge tier on a pull request"
expect fail push refs/heads/main post-merge true false skipped \
  "success success success skipped success skipped skipped" \
  "the post-merge tier on a push to main"
expect fail pull_request refs/pull/1/merge pull-request true true skipped \
  "success success success success success success skipped" \
  "a Windows path that was required and skipped"
expect fail push refs/heads/develop post-merge false false skipped \
  "success success success skipped success skipped skipped" \
  "a docs-only push to develop"
expect fail pull_request refs/pull/1/merge pull-request true false success \
  "success success success success success success success" \
  "a Windows job that ran without the Windows path"
expect fail pull_request refs/pull/1/merge pull-request true false skipped \
  "success success failure success success skipped skipped" \
  "a failed shard"
expect fail pull_request refs/pull/1/merge pull-request true false skipped \
  "success cancelled success success success skipped skipped" \
  "a cancelled job"
expect fail pull_request refs/pull/1/merge pull-request true true failure \
  "success success success success success success failure" \
  "a failed Windows job"

[[ "$failed" == 0 ]] || exit 1
echo "ci-check-result: every combination matched"
