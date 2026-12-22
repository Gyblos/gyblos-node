#!/bin/sh
# Publishes the installer of one seller release; runs only in the release workflow
# (.github/workflows/release-seller-image.yml), after scripts/release-image.sh has pushed and signed the
# image. Pins a copy of install.sh to that image, signs the copy keyless with the workflow's GitHub
# identity and creates the GitHub release of the pushed tag with install.sh, its SHA-256 and its
# Sigstore bundle. From NATIVE_PINS and NATIVE_DIR (scripts/release-native.sh, required) it also checks the
# packaged sellers' signatures and checksums, pins install.sh to them and attaches them; install.ps1 is
# pinned to the Windows seller and signed the same way. Only a version newer than the latest release becomes latest (what
# https://gyblos.com/install.sh serves) and moves `beta`, so an older line's patch never replaces it.
# Re-running it finishes a partial publish: an existing release gets its files replaced, and a release
# that is already latest still moves `beta`. Nothing is committed to the repository
# (docs/running-a-node.md#releasing-the-seller-image).
#
#   sh scripts/publish-installer.sh <ghcr.io/gyblos/seller:<version>@sha256:<digest>>
set -eu

REPOSITORY=ghcr.io/gyblos/seller
CHANNEL=beta
ISSUER=https://token.actions.githubusercontent.com

die() {
  printf 'publish-installer: %s\n' "$*" >&2
  exit 1
}

reference=${1:-}
printf '%s\n' "$reference" |
  grep -Eq '^ghcr\.io/gyblos/seller:[0-9]+\.[0-9]+\.[0-9]+(-[0-9A-Za-z]+(\.[0-9A-Za-z]+)*)?@sha256:[0-9a-f]{64}$' ||
  die "not a seller release reference: '$reference'"
version=${reference#"$REPOSITORY:"}
version=${version%@*}
digest=${reference#*@}
node "$(dirname "$0")/semver-newer.ts" "$version" >/dev/null 2>&1 ||
  die "not a semantic version: '$version'"
# Keyless signing binds the installer to the workflow's identity; anywhere else it would sign as a person.
[ "${GITHUB_ACTIONS:-}" = true ] && [ -n "${ACTIONS_ID_TOKEN_REQUEST_URL:-}" ] ||
  die 'publishes only in the release workflow: push the tag v<version> from main.'
tag=${GITHUB_REF_NAME:-}
[ "$tag" = "v$version" ] || die "the tag '$tag' does not name the release $version."

cd "$(git rev-parse --show-toplevel)"
out=$(mktemp -d)
trap 'rm -rf "$out"' EXIT
native_files=
# Every release carries its packaged sellers: an installer without them would strand native installs.
[ -n "${NATIVE_PINS:-}" ] && [ -d "${NATIVE_DIR:-}" ] ||
  die 'NATIVE_PINS and NATIVE_DIR (from the native job) are required.'
if [ -n "${NATIVE_PINS:-}" ]; then
  for pin in $NATIVE_PINS; do
    [ "${pin%%=*}" != win32-x64 ] || continue
    archive=$NATIVE_DIR/gyblos-$version-${pin%%=*}.tar.gz
    [ "$(sha256sum "$archive" | cut -d ' ' -f 1)" = "${pin#*=}" ] ||
      die "$archive does not match its pinned checksum."
    cosign verify-blob \
      --bundle "$archive.sigstore.json" \
      --certificate-identity "$GITHUB_SERVER_URL/$GITHUB_WORKFLOW_REF" \
      --certificate-oidc-issuer "$ISSUER" \
      "$archive" >/dev/null ||
      die "the signature of $archive does not verify."
    native_files="$native_files $archive $archive.sha256 $archive.sigstore.json"
  done
fi
cp install.sh "$out/install.sh"
sh scripts/pin-installer.sh "$reference" "$out/install.sh" >/dev/null
for installer in install.sh; do
  (cd "$out" && sha256sum "$installer" >"$installer.sha256")
  cosign sign-blob --yes --bundle "$out/$installer.sigstore.json" "$out/$installer" >/dev/null
  cosign verify-blob \
    --bundle "$out/$installer.sigstore.json" \
    --certificate-identity "$GITHUB_SERVER_URL/$GITHUB_WORKFLOW_REF" \
    --certificate-oidc-issuer "$ISSUER" \
    "$out/$installer" >/dev/null ||
    die "the $installer signature does not verify."
done

# Prints the tag name at a releases API path, or nothing when GitHub answers a clear 404; any other
# failure stops before publishing.
release_tag() {
  if found=$(gh api "repos/$GITHUB_REPOSITORY/releases/$1" --jq .tag_name 2>&1); then
    printf '%s' "$found"
  else
    case "$found" in
      *'HTTP 404'*) ;;
      *) die "could not read the release $1: $found" ;;
    esac
  fi
}
current=$(release_tag latest)
existing=$(release_tag "tags/$tag")
latest=true
if [ -n "$current" ] && [ "$current" != "$tag" ]; then
  status=0
  node scripts/semver-newer.ts "$version" "${current#v}" || status=$?
  case "$status" in
    0) ;;
    1) latest=false ;;
    *) die "could not compare $version with the latest release $current." ;;
  esac
fi

run="$GITHUB_SERVER_URL/$GITHUB_REPOSITORY/actions/runs/$GITHUB_RUN_ID"
identity="$GITHUB_SERVER_URL/$GITHUB_WORKFLOW_REF"
cat >"$out/notes.md" <<EOF
Gyblos $version: the desktop app for buyers and the seller node.

## Changes

Upgrade buyers before sellers. Sellers running beta.20 require a buyer signed in with GitHub. This means beta.19 buyers cannot buy from them or use their free offers.

### For buyers

- Install the new desktop app and sign in with GitHub. In the CLI, update with \`npm install -g gyblos@$version\` and run \`gyblos buyer login\` in your existing profile. Free and paid requests, including those made with API keys, need a session. Keep your profile and wallet. You can still recover funds from Help without signing in.
- A new CLI buyer can find free models without a seller list. Paid chats reuse recent channel checks to reduce the wait between messages. Use \`gyblos buyer chat --timing\` to see how long it takes to get the first text.
- In Billing, choose Check status on an opening channel to see whether it is ready. This does not withdraw funds. If a channel is still open ten minutes after expiry, a running buyer can start a withdrawal and spend SOL on network fees. The seller keeps the full grace period. Wait for settlement before spending again on an unresolved payment.

### For sellers

- Wait until the new desktop downloads and CLI are available before updating your node. Keep the seller running while it settles pending work. By default it closes a funded channel after one hour if no request has ever been reserved on it.
- The seller rejects \`disable_thinking\`. Remove it from each engine. For OpenAI-compatible engines that need a switch, use \`thinking = "chat_template"\` with a compatible local server or \`thinking = "enable_thinking"\` with a compatible hosted provider. Keep \`reasoning = ["off"]\` on the offer. See the [vLLM guide](https://docs.gyblos.com/en/sellers/vllm) and [seller configuration](https://docs.gyblos.com/en/reference/configuration).

### Also relevant when upgrading from before beta.19

- Buyers: a new paid channel lasts 23 h 50 min by default, up from 1 h. When the desktop app loads its buyer settings, a config still at exactly 1 h is moved to the new default. CLI configs keep their value.
- Buyers: the desktop app keeps the last verified balance on screen when a later read fails. An unavailable balance is read again after 5 s and then 15 s.
- Buyers: a warm paid request reuses an open channel's status read if that read is less than one second old, so it makes fewer chain reads.
- RPC URLs must use https. Plain http is accepted only for localhost, 127.0.0.1 or [::1]. Roles, \`GYBLOS_RPC_URL\` and the mainnet installer refuse any other plain http endpoint, and the error names the setting. A role file that holds such an endpoint is refused when it loads: edit its \`rpcUrl\` to https by hand.
- Paid declared offers: when an answer is more than twice Gyblos's own estimate, it is still delivered and billed within your limits. The buyer then stops choosing that seller for later paid requests until the buyer restarts or sixteen other overbilled sellers have since been stopped.
- Buyers: with a seller pinned (\`pinned_node_id\` or \`--seller\`), a request asks that seller for its quote without waiting for the other sellers to reply first.
- Buyers: the model catalog loads faster. A slow model no longer holds up the reads of the models listed after it.
- Buyers: when this buyer process is still holding its own payment journal, a channel check waits up to 2 seconds for it, instead of failing at once.
- Buyers: \`gyblos buyer chat --timing\` prints a \`Timing:\` line after each answer, showing how long each step took. Without the flag, each answer prints as before.

## Desktop app

Use AI models served on the Gyblos network. Download the file for your system; the same release run
attaches the desktop files a few minutes after the release appears.

| System | File |
| --- | --- |
| macOS, Apple Silicon (M1 or newer) | \`gyblos-desktop-$version-darwin-arm64.dmg\` |
| Ubuntu or Debian, x64 | \`gyblos-desktop-$version-linux-x64.deb\` |
| Other Linux, x64 | \`gyblos-desktop-$version-linux-x64.tar.gz\` |

Windows: the desktop app is no longer shipped on Windows. Keep your recovery file and its recovery password.
\`gyblos\` does not see the desktop app's wallet or open recovery files, so restore the wallet in the Gyblos desktop
app on macOS or Linux. Without a recovery file, the wallet exists only on this computer: do not delete the desktop
app's data. \`gyblos buyer init\` creates a new, empty wallet.

## Seller node

- Install or update: \`curl -fsSL https://gyblos.com/install.sh -o install.sh && sh install.sh\`
  (gyblos.com serves the installer of the latest release).
- \`install.sh\` installs the image \`$reference\`, or without Docker the packaged seller
  \`gyblos-$version-<target>.tar.gz\` (macOS arm64, Linux x64 and arm64), pinned by checksum.
- Windows: \`npm install -g gyblos\`; the same seller is on npm for every platform. If \`gyblos seller update\`
  on a Windows seller set up with beta.18's \`install.ps1\` stops with \`could not download install.ps1 from the
  latest release; try again later\`, retrying does not help: later releases do not attach \`install.ps1\`. Install
  with \`npm install -g gyblos\` instead. If your seller used a custom \`GYBLOS_HOME\`, set the same folder before you
  run \`gyblos seller start\`. The foreground \`gyblos seller start\` does not read \`seller.env\`, so set each variable
  in \`seller.env\` (for example an API key) in the same PowerShell window first: \`\$env:NAME = 'value'\`. Remove the
  old scheduled task (next item) before you start the npm seller.
- Windows seller service: the Windows installer and its service are removed. A Windows seller runs from the \`gyblos\` CLI in the foreground (\`gyblos seller start\`). If you set up an earlier Windows seller, end and delete its scheduled task \`Gyblos\Seller-<id>\`: find \`<id>\` with \`schtasks /Query /FO LIST | findstr /i Gyblos\`, then run \`schtasks /End /TN "Gyblos\Seller-<id>"\` and \`schtasks /Delete /TN "Gyblos\Seller-<id>" /F\`. Check that no \`node.exe\` runs \`gyblos\`: in PowerShell, run \`Get-CimInstance Win32_Process -Filter "Name='node.exe'" | Select-Object ProcessId,CommandLine\` and look for \`gyblos\` in the output.

## CLI changes for scripts

- \`--json\` writes a result document: \`{"ok": true, "version": 1, "data": ...}\`, or \`{"ok": false, "version": 1, "code": ..., "message": ..., "remediation": ...}\` on failure, with an optional \`detail\`. This covers every command that lists \`--json\`, including \`buyer sellers\`, \`buyer channels\`, \`buyer chat\` and \`seller promo list\`. \`logs --json\` writes one document per record instead.
- On mainnet, \`buyer withdraw --json\` needs \`--yes\`. \`buyer channels close <seller id prefix> --json\` needs it only when the seller does not settle and the buyer closes on chain. Without it in those cases, the \`--json\` command refuses.
- New homes default to mainnet, where beta.18 defaulted to devnet: \`buyer init\` and \`seller init\` use mainnet unless you pass \`--network devnet\`, which is for tests.

Seller and installer flags and exit codes are in the [CLI reference](https://docs.gyblos.com/en/reference/cli); buyer commands are on the [buyer command line page](https://docs.gyblos.com/en/buyers/command-line).

## Going back

Before returning to beta.19, remove the new engine thinking and offer reasoning settings. Older buyers cannot obtain new quotes from sellers that require GitHub sign-in. Keep your profile and payment journals intact.

Going back to beta.18 or earlier is not supported once a payment journal holds more than 16 closed generations: those releases refuse such a journal. A seller on beta.18 or earlier also refuses a renewal past 16 generations before it takes a deposit, so update sellers before their buyers renew past 16 generations. Releases before beta.11 cannot read any renewed journal.

Some beta.19 settings make older releases refuse their config, so remove them before you go back:

- A seller on beta.18 or earlier refuses a node config that sets \`disable_thinking\` on an engine. Remove that line.
- A buyer on beta.18 or earlier refuses a buyer config that has \`[[confirmed_listings]]\` entries, which this release's desktop app and \`gyblos buyer chat\` write. Delete those tables, and the older buyer loads the rest of the file.
- A buyer on beta.18 or earlier refuses a buyer config that sets \`catalog_models = true\`, which you can set by hand. Remove that line.

## Verify a download

- Checksum: every archive and installer has a \`.sha256\` next to it. Put both in one folder and run
  \`shasum -a 256 -c <file>.sha256\` (macOS, Linux), or compare the output of
  \`certutil -hashfile <file> SHA256\` with it (Windows).
- Seller archives and installers: each \`.sigstore.json\` is a keyless signature by this release's
  workflow ([release run]($run)). With cosign 3 or later:
  \`cosign verify-blob <file> --bundle <file>.sigstore.json --certificate-identity $identity --certificate-oidc-issuer $ISSUER\`
- Seller image: \`cosign verify $reference --certificate-identity $identity --certificate-oidc-issuer $ISSUER\`
- Desktop app on macOS: \`spctl --assess --type execute -vv Gyblos.app\` prints
  \`source=Notarized Developer ID\` for a signed build.
EOF
files="$out/install.sh $out/install.sh.sha256 $out/install.sh.sigstore.json$native_files"
if [ -z "$existing" ]; then
  # shellcheck disable=SC2086 # paths without spaces
  gh release create "$tag" $files \
    --verify-tag \
    --title "Gyblos $version" \
    --notes-file "$out/notes.md" \
    --generate-notes \
    --latest="$latest" >/dev/null
else
  # A previous run created the release; replace its files with this run's signed copies.
  # shellcheck disable=SC2086
  gh release upload "$tag" $files --clobber >/dev/null
  [ "$latest" = false ] || [ "$current" = "$tag" ] || gh release edit "$tag" --latest >/dev/null
fi

if [ "$latest" = true ]; then
  docker buildx imagetools create --tag "$REPOSITORY:$CHANNEL" "$REPOSITORY@$digest"
  printf 'Published release %s with its installer, marked latest, and moved :%s.\n' "$tag" "$CHANNEL"
else
  printf 'Published release %s with its installer; %s stays latest.\n' "$tag" "$current"
fi
