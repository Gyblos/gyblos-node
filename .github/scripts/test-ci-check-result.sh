#!/usr/bin/env bash
set -euo pipefail
here=$(cd "$(dirname "$0")" && pwd)
check="$here/ci-check-result.sh"
root=$(cd "$here/../.." && pwd)
failed=0

expect() {
  local wanted="$1" event="$2" ref="$3" tier="$4" selected="$5" what="$6"
  local results="${7:-success success}" status=0 want=0
  TIER="$tier" EVENT="$event" REF="$ref" SELECTED="$selected" \
    RESULTS="$results" bash "$check" >/dev/null 2>&1 || status=$?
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

pr=(pull_request refs/pull/1/merge pull-request)
queue=(merge_group refs/heads/gh-readonly-queue/develop/pr-1-sha full)
release=(push refs/heads/main full)
landed=(push refs/heads/develop post-merge)
all="test:[1,2,3]:success lab:[1,2,3]:success build:true:success windows:true:success"
none="test:[]:skipped lab:[]:skipped build:false:skipped windows:false:skipped"
merged="test:[1,2,3]:skipped lab:[1,2,3]:skipped build:true:skipped windows:true:skipped"

expect pass "${pr[@]}" "$all" "a pull request that ran everything"
expect pass "${pr[@]}" "$none" "a pull request that affects no test"
expect pass "${pr[@]}" "${none/"lab:[]:skipped"/lab:[1]:success}" "a pull request that affects one lab shard"
expect pass "${queue[@]}" "$all" "a merge queue run that ran everything"
expect pass "${queue[@]}" "$none" "a merge queue run that affects no test"
expect pass "${release[@]}" "$all" "a push to main"
expect pass "${landed[@]}" "$merged" "a push to develop"

for job in test lab build windows; do
  for result in skipped failure cancelled; do
    expect fail "${pr[@]}" "$(sed -E "s/($job:[^ ]*:)success/\\1$result/" <<<"$all")" "a selected $job job that ended $result"
  done
  expect fail "${pr[@]}" "$(sed -E "s/($job:[^ ]*:)skipped/\\1success/" <<<"$none")" "a $job job that ran unselected"
  expect fail "${pr[@]}" "$(sed -E "s/$job:[^ ]*:/$job::/" <<<"$all")" "a $job job with no selection"
done
expect fail "${pr[@]}" "" "no selection at all"
expect fail "${landed[@]}" "${merged/"lab:[1,2,3]:skipped"/lab:[1,2,3]:success}" "a push to develop that ran its lab shards"
expect fail "${landed[@]}" "$all" "a push to develop that ran every suite"
expect fail pull_request refs/pull/1/merge post-merge "$merged" "the post-merge tier on a pull request"
expect fail push refs/heads/main post-merge "$merged" "the post-merge tier on a push to main"
expect fail "${pr[@]}" "$all" "a failed static job" "success failure"
expect fail "${pr[@]}" "$all" "a cancelled static job" "success cancelled"

[[ "$failed" == 0 ]] || exit 1
echo "ci-check-result: every combination matched"
