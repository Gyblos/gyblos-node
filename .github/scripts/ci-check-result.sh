#!/usr/bin/env bash
set -euo pipefail

if [[ "${TIER}" == post-merge && ( "${EVENT}" != push || "${REF}" != refs/heads/develop ) ]]; then
  echo "The post-merge tier runs only from a push to develop."
  exit 1
fi
case "${WINDOWS_SELECTED}/${WINDOWS}/${TIER}" in
  true/success/pull-request | true/success/full | \
  false/skipped/pull-request | false/skipped/full | \
  true/skipped/post-merge) ;;
  *) echo "Unexpected Windows check results"; exit 1 ;;
esac
for result in ${RESULTS}; do
  case "${result}" in
    success | skipped) ;;
    *) echo "A CI part ended with: ${result}"; exit 1 ;;
  esac
done
