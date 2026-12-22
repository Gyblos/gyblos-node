#!/usr/bin/env bash
set -euo pipefail
set -f

if [[ "${TIER}" == post-merge && ( "${EVENT}" != push || "${REF}" != refs/heads/develop ) ]]; then
  echo "The post-merge tier runs only from a push to develop."
  exit 1
fi
seen=0
for entry in ${SELECTED}; do
  IFS=: read -r job selection result <<<"${entry}"
  case "${selection}" in
    true | '['[1-9]*']') wanted=success ;;
    false | '[]') wanted=skipped ;;
    *) echo "No selection for ${job}"; exit 1 ;;
  esac
  if [[ "${TIER}" == post-merge && "${job}" != lab ]]; then wanted=skipped; fi
  if [[ "${result}" != "${wanted}" ]]; then
    echo "${job} ended with ${result}, expected ${wanted}"
    exit 1
  fi
  seen=$((seen + 1))
done
[[ "${seen}" == 4 ]] || { echo "Expected four selected jobs, got ${seen}"; exit 1; }
for result in ${RESULTS}; do
  case "${result}" in
    success | skipped) ;;
    *) echo "A CI part ended with: ${result}"; exit 1 ;;
  esac
done
