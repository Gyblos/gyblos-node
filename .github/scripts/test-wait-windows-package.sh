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
  if [[ "${NO_REPLACEMENT:-}" == true ]]; then
    (( ++polls <= 7 ))
    return
  fi
  [[ "$1" == 5 && -n "${NEXT_JOBS:-}" ]] || return 1
  JOBS=$NEXT_JOBS
  unset NEXT_JOBS
}
export -f sleep
expect_attempt() {
  local result
  result=$(bash wait-windows-package.sh)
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
expect_attempt 2
export polls=0
if message=$(NO_REPLACEMENT=true bash wait-windows-package.sh 2>&1); then exit 1; fi
[[ "$message" == *"Re-run all CI jobs"* ]]
for conclusion in failure skipped cancelled timed_out; do
  JOBS=$(printf '1\tcompleted\tsuccess\n2\tcompleted\t%s' "$conclusion")
  if bash wait-windows-package.sh; then exit 1; fi
done
JOBS=error
if bash wait-windows-package.sh; then exit 1; fi
