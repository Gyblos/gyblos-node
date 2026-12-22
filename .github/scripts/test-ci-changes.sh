#!/usr/bin/env bash
# Exercise the hosted change selector against real committed trees, including deletions.
set -euo pipefail
selector="$(cd "$(dirname "$0")" && pwd)/ci-changes.sh"
scratch=$(mktemp -d)
trap 'rm -rf "$scratch"' EXIT
cd "$scratch"
git init -q
git config user.name "CI fixture"
git config user.email "ci@example.invalid"
git config commit.gpgsign false
git config core.hooksPath /dev/null
mkdir -p tests apps/docs
touch tests/windows-install.test.ts LICENSE
git add .
git commit -qm base
base=$(git rev-parse HEAD)
develop=refs/heads/develop
main=refs/heads/main

expect() {
  local actual
  actual=$(EVENT="$1" TARGET="$2" REF="$3" BASE="$4" bash "$selector")
  [[ "$actual" == "$(printf 'tier=%s\ncli_e2e_only=%s\ncode=%s' "$5" "$6" "$7")" ]] || {
    printf 'Unexpected selection for %s/%s (%s): %s\n' "$1" "$2" "$(git log -1 --format=%s)" "$actual" >&2
    exit 1
  }
}

touch apps/docs/page.md
git add .
git commit -qm docs
expect pull_request develop refs/pull/1/merge "$base" pull-request false false
expect pull_request main refs/pull/1/merge "$base" full false true
expect merge_group "" refs/heads/gh-readonly-queue/develop/pr-1-sha "$base" full false true
touch tests/buyer-key-preflight.test.ts
git add .
git commit -qm ordinary
expect pull_request develop refs/pull/1/merge "$base" pull-request false true
expect push "" "$develop" "$base" post-merge true true
expect push "" "$main" "$base" full false true
expect schedule "" "$develop" "$base" full false true
expect pull_request develop refs/pull/1/merge unavailable pull-request false true

prior=$(git rev-parse HEAD)
git mv tests/windows-install.test.ts tests/renamed.test.ts
git commit -qm rename
expect pull_request develop refs/pull/1/merge "$prior" pull-request false true

prior=$(git rev-parse HEAD)
touch pnpm-lock.yaml
git add .
git commit -qm distribution
expect pull_request develop refs/pull/1/merge "$prior" pull-request false true

prior=$(git rev-parse HEAD)
git mv LICENSE OLD-LICENSE
git commit -qm license
expect pull_request develop refs/pull/1/merge "$prior" pull-request false true

for path in .gitattributes tools/windows/manifest.txt .dockerignore compose.yaml NOTICE apps/desktop/resources/icon.png tests/support/desktop-packaging.ts tests/node-packaged.test.ts tests/npm-packages.test.ts install.sh scripts/release-native.sh scripts/publish-npm.sh; do
  prior=$(git rev-parse HEAD)
  mkdir -p "$(dirname "$path")"
  touch "$path"
  git add .
  git commit -qm "code path $path"
  expect pull_request develop refs/pull/1/merge "$prior" pull-request false true
done
