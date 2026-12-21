#!/usr/bin/env bash
set -euo pipefail
here=$(cd "$(dirname "$0")" && pwd)
check="$here/ci-check-result.sh"
root=$(cd "$here/../.." && pwd)
failed=0

expect() {
  local wanted="$1" event="$2" ref="$3" tier="$4" selected="$5"
  local windows="$6" results="$7" what="$8"
  local status=0
  TIER="$tier" EVENT="$event" REF="$ref" WINDOWS_SELECTED="$selected" \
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

expect fail pull_request refs/pull/1/merge pull-request true skipped \
  "success success success success success success skipped" \
  "a code change whose Windows job was skipped"
expect pass pull_request refs/pull/1/merge pull-request true success \
  "success success success success success success success" \
  "a pull request that ran the Windows path"
expect pass push refs/heads/main full true success \
  "success success success success success success success" \
  "a push to main that ran the Windows path"
expect pass merge_group refs/heads/gh-readonly-queue/develop/pr-1-sha full true success \
  "success success success success success success success" \
  "a merge queue run that ran the Windows path"
expect pass pull_request refs/pull/1/merge pull-request false skipped \
  "success success success skipped success skipped skipped" \
  "a docs-site-only pull request"
expect pass merge_group refs/heads/gh-readonly-queue/develop/pr-1-sha full false skipped \
  "success success success skipped success skipped skipped" \
  "a merge queue run whose change does not reach Windows"
expect pass push refs/heads/develop post-merge true skipped \
  "success success success skipped success skipped skipped" \
  "a push to develop"

expect fail pull_request refs/pull/1/merge post-merge true skipped \
  "success success success skipped success skipped skipped" \
  "the post-merge tier on a pull request"
expect fail push refs/heads/main post-merge true skipped \
  "success success success skipped success skipped skipped" \
  "the post-merge tier on a push to main"
expect fail push refs/heads/develop post-merge true success \
  "success success success skipped success skipped skipped" \
  "a Windows job that ran on the post-merge tier"
expect fail push refs/heads/develop post-merge false skipped \
  "success success success skipped success skipped skipped" \
  "a docs-only push to develop"
expect fail pull_request refs/pull/1/merge pull-request false success \
  "success success success success success success success" \
  "a Windows job that ran without code changes"
expect fail pull_request refs/pull/1/merge pull-request true success \
  "success success failure success success success success" \
  "a failed shard"
expect fail pull_request refs/pull/1/merge pull-request true success \
  "success cancelled success success success success success" \
  "a cancelled job"
expect fail pull_request refs/pull/1/merge pull-request true failure \
  "success success success success success success failure" \
  "a failed Windows job"

[[ "$failed" == 0 ]] || exit 1
echo "ci-check-result: every combination matched"
