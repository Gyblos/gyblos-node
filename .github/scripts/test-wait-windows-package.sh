set -euo pipefail
cd "$(dirname "$0")"
export GITHUB_REPOSITORY=fixture/repo GITHUB_RUN_ID=123 GITHUB_RUN_ATTEMPT=2 SELECTION_ATTEMPT=1
export JOBS
gh() {
  [[ "$*" == *"repos/fixture/repo/actions/runs/123/jobs?filter=all&per_page=100"* ]] || return 1
  [[ "$JOBS" != error ]] || return 1
  printf '%s\n' "$JOBS"
}
export -f gh
sleep() {
  [[ "$1" == 5 ]] || return 1
  SECONDS=$((SECONDS + ${TICK_SECONDS:-5}))
  (( SECONDS <= 1200 )) || return 1
  if (( ++polls >= ${VISIBLE_AFTER:-1} )) && [[ -n "${NEXT_JOBS:-}" ]]; then
    JOBS=$NEXT_JOBS
    unset NEXT_JOBS
  fi
}
export -f sleep
export polls=0
wait_for_package() {
  bash -c 'unset SECONDS; SECONDS=0; source ./wait-windows-package.sh'
}
expect_attempt() {
  local result
  result=$(wait_for_package)
  [[ "$result" == "attempt=$1" ]]
}

JOBS=$'1\tcompleted\tsuccess\n2\tcompleted\tsuccess'
expect_attempt 2
JOBS=$'1\tcompleted\tsuccess'
expect_attempt 1
export NEXT_JOBS=$'2\tcompleted\tsuccess'
SELECTION_ATTEMPT=2
expect_attempt 2
JOBS=$'2\tin_progress\t-\n1\tcompleted\tsuccess'
expect_attempt 2
JOBS=''
expect_attempt 2
SELECTION_ATTEMPT=1
JOBS=$'1\tcompleted\tfailure'
VISIBLE_AFTER=7 expect_attempt 2
TICK_SECONDS=1165 expect_attempt 2
if message=$(NEXT_JOBS='' TICK_SECONDS=195 wait_for_package 2>&1); then exit 1; fi
[[ "$message" == *"Re-run all CI jobs"* ]]
for conclusion in failure skipped cancelled timed_out; do
  JOBS=$(printf '1\tcompleted\tsuccess\n2\tcompleted\t%s' "$conclusion")
  if wait_for_package; then exit 1; fi
done
JOBS=error
if wait_for_package; then exit 1; fi
