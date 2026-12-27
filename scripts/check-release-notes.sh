#!/bin/sh
set -eu

version=${1:?expected a release version}
notes=$(sed -n '/^## Changes/p' "$(dirname "$0")/publish-installer.sh")
if [ "$notes" != "## Changes in $version" ]; then
  printf 'Update the release notes for %s in scripts/publish-installer.sh before publishing.\n' "$version" >&2
  exit 1
fi
