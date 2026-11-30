set -euo pipefail
historical_failures=0
while true; do
  jobs=$(gh api --paginate "repos/$GITHUB_REPOSITORY/actions/runs/$GITHUB_RUN_ID/jobs?filter=all&per_page=100" \
    --jq '.jobs[] | select(.name == "windows-package") | [.run_attempt, .status, (.conclusion // "-")] | @tsv')
  read -r attempt status conclusion < <(printf '%s\n' "$jobs" | sort -k1,1nr | sed -n '1p')
  if [[ "$attempt" =~ ^[1-9][0-9]*$ ]] && (( attempt >= SELECTION_ATTEMPT && attempt <= GITHUB_RUN_ATTEMPT )); then
    if [[ "$status" == completed && "$conclusion" == success ]]; then
      echo "attempt=$attempt"
      exit 0
    fi
    if [[ "$status" == completed ]]; then
      if [[ "$attempt" == "$GITHUB_RUN_ATTEMPT" ]]; then
        echo "Windows package attempt $attempt ended with $conclusion" >&2
        exit 1
      fi
      if (( ++historical_failures > 6 )); then
        echo "Package attempt $attempt ended with $conclusion and no replacement is visible. Re-run all CI jobs." >&2
        exit 1
      fi
    fi
  fi
  sleep 5
done
