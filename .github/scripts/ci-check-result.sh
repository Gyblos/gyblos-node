#!/usr/bin/env bash
set -euo pipefail

if [[ "${TIER}" == post-merge && ( "${EVENT}" != push || "${REF}" != refs/heads/develop ) ]]; then
  echo "The post-merge tier runs only from a push to develop."
  exit 1
fi
if [[ "${FULL}" == true && ( -z "${BUILT_ATTEMPT}" || "${BUILT_ATTEMPT}" != "${TESTED_ATTEMPT}" ) ]]; then
  echo "Windows must test the current package. Re-run all jobs."
  exit 1
fi
case "${CODE}/${FULL}/${WINDOWS}/${PACKAGE}/${TIER}" in
  true/true/success/success/pull-request | true/true/success/success/full | \
  true/false/success/skipped/pull-request | true/false/success/skipped/full | \
  false/false/skipped/skipped/pull-request | false/false/skipped/skipped/full | \
  true/false/skipped/skipped/post-merge) ;;
  *) echo "Unexpected Windows check results"; exit 1 ;;
esac
for result in ${RESULTS}; do
  case "${result}" in
    success | skipped) ;;
    *) echo "A CI part ended with: ${result}"; exit 1 ;;
  esac
done
