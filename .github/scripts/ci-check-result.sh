#!/usr/bin/env bash
set -euo pipefail

if [[ "${TIER}" == post-merge && ( "${EVENT}" != push || "${REF}" != refs/heads/develop ) ]]; then
  echo "The post-merge tier runs only from a push to develop."
  exit 1
fi
case "${CODE}/${FULL}/${WINDOWS}/${TIER}" in
  true/true/success/pull-request | true/true/success/full | \
  true/false/skipped/pull-request | true/false/skipped/full | \
  false/false/skipped/pull-request | false/false/skipped/full | \
  true/false/skipped/post-merge) ;;
  *) echo "Unexpected Windows check results"; exit 1 ;;
esac
for result in ${RESULTS}; do
  case "${result}" in
    success | skipped) ;;
    *) echo "A CI part ended with: ${result}"; exit 1 ;;
  esac
done
