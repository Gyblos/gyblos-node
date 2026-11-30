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
  [[ "$1" == 5 && -n "${NEXT_JOBS:-}" ]] || return 1
  JOBS=$NEXT_JOBS
  unset NEXT_JOBS
}
export -f sleep

JOBS=$'1\tcompleted\tsuccess\n2\tcompleted\tsuccess'
[[ "$(bash wait-windows-package.sh)" == attempt=2 ]]
JOBS=$'1\tcompleted\tsuccess'
[[ "$(bash wait-windows-package.sh)" == attempt=1 ]]
export NEXT_JOBS=$'2\tcompleted\tsuccess'
SELECTION_ATTEMPT=2
[[ "$(bash wait-windows-package.sh)" == attempt=2 ]]
JOBS=$'2\tin_progress\t-\n1\tcompleted\tsuccess'
[[ "$(bash wait-windows-package.sh)" == attempt=2 ]]
JOBS=''
[[ "$(bash wait-windows-package.sh)" == attempt=2 ]]
for conclusion in failure skipped cancelled timed_out; do
  JOBS=$(printf '1\tcompleted\tsuccess\n2\tcompleted\t%s' "$conclusion")
  if bash wait-windows-package.sh; then exit 1; fi
done
JOBS=error
if bash wait-windows-package.sh; then exit 1; fi
