#!/usr/bin/env bash
set -euo pipefail
here=$(cd "$(dirname "$0")" && pwd)
check="$here/ci-check-result.sh"
root=$(cd "$here/../.." && pwd)
failed=0

expect() {
  local wanted="$1" event="$2" ref="$3" tier="$4" code="$5" full="$6"
  local windows="$7" package="$8" built="$9" tested="${10}" results="${11}" what="${12}"
  local status=0
  TIER="$tier" EVENT="$event" REF="$ref" CODE="$code" FULL="$full" \
    WINDOWS="$windows" PACKAGE="$package" BUILT_ATTEMPT="$built" \
    TESTED_ATTEMPT="$tested" RESULTS="$results" bash "$check" >/dev/null 2>&1 || status=$?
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

expect pass pull_request refs/pull/1/merge pull-request true false success skipped "" "" \
  "success success success skipped success skipped skipped skipped" \
  "a pull request without the Windows path"
expect pass pull_request refs/pull/1/merge pull-request true true success success 1 1 \
  "success success success success success success success success" \
  "a pull request that ran the Windows path"
expect pass push refs/heads/main full true true success success 3 3 \
  "success success success success success success success success" \
  "a push to main that ran the Windows path"
expect pass pull_request refs/pull/1/merge pull-request false false skipped skipped "" "" \
  "success success success skipped success skipped skipped skipped" \
  "a docs-site-only pull request"
expect pass pull_request refs/pull/1/merge full false false skipped skipped "" "" \
  "success success success skipped success skipped skipped skipped" \
  "a docs-site-only pull request into main"
expect pass push refs/heads/develop post-merge true false skipped skipped "" "" \
  "success success success skipped success skipped skipped skipped" \
  "a push to develop"

expect fail pull_request refs/pull/1/merge post-merge true false skipped skipped "" "" \
  "success success success skipped success skipped skipped skipped" \
  "the post-merge tier on a pull request"
expect fail push refs/heads/main post-merge true false skipped skipped "" "" \
  "success success success skipped success skipped skipped skipped" \
  "the post-merge tier on a push to main"
expect fail pull_request refs/pull/1/merge pull-request true false skipped skipped "" "" \
  "success success success skipped success skipped skipped skipped" \
  "a code change that never ran the Windows path"
expect fail push refs/heads/develop post-merge false false skipped skipped "" "" \
  "success success success skipped success skipped skipped skipped" \
  "a docs-only push to develop"
expect fail pull_request refs/pull/1/merge pull-request true true success success 1 2 \
  "success success success success success success success success" \
  "a Windows test of a different package attempt"
expect fail pull_request refs/pull/1/merge pull-request true true success success "" "" \
  "success success success success success success success success" \
  "the Windows path without package attempts"
expect fail pull_request refs/pull/1/merge pull-request true false success skipped "" "" \
  "success success failure skipped success skipped skipped skipped" \
  "a failed shard"
expect fail pull_request refs/pull/1/merge pull-request true false success skipped "" "" \
  "success cancelled success skipped success skipped skipped skipped" \
  "a cancelled job"
expect fail pull_request refs/pull/1/merge pull-request true false skipped skipped "" "" \
  "success success success skipped success skipped skipped failure" \
  "a failed Windows job that should not have run"

[[ "$failed" == 0 ]] || exit 1
echo "ci-check-result: every combination matched"
