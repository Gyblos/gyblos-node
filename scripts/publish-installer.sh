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
sh scripts/check-release-notes.sh "$version"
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

## Changes in 0.1.0-beta.20

**Update buyers before sellers.** Sellers running beta.20 require buyers to sign in with GitHub.
That means beta.19 buyers cannot use their free or paid offers.

### For buyers

- Update the desktop app and sign in with GitHub. For the CLI, run \`npm install -g gyblos@$version\`
  and then \`gyblos buyer login\` with your existing profile. Requests made with API keys also need an active session.
- Paid chats can start responding sooner because they reuse recent checks on an open channel.
  Run \`gyblos buyer chat --timing\` to see how long it takes to receive the first text.
- The desktop app keeps your session while it is valid, retries renewal after a brief network outage
  and checks your session when your computer wakes up.
- When you switch or restore a wallet, the desktop app refreshes the balance once the buyer switches
  to that address. If the balance is unavailable, the app keeps trying in the background.
- A paid conversation can hold up to 1 MiB and an answer up to 32,768 tokens. An open channel can be
  recharged without closing it. This needs a seller running beta.20.
- To pay for answers from \`qwen3.6-35b-a3b\` or \`deepseek-v4.1-flash-1214\` with the CLI, first run
  \`gyblos tokenizer --model <model>\`. The buyer now counts their tokens itself.
- If a payment is interrupted and its seller does not close the channel, a running buyer starts closing it
  ten minutes after the channel expires. You pay the network fees in SOL.

### For sellers

Wait until the new desktop app and CLI are available before updating your node.
Remove \`disable_thinking\` from your engine settings before restarting. Gyblos now rejects that option.
For OpenAI-compatible engines that need this setting, use \`thinking = "chat_template"\` with a compatible
local server or \`thinking = "enable_thinking"\` with a compatible hosted provider. Keep \`reasoning = ["off"]\`
on the offer.

- If you sell \`qwen3.6-35b-a3b\` or \`deepseek-v4.1-flash-1214\`, run the beta.20 command
  \`gyblos tokenizer --model <model>\` before restarting. In Docker, run
  \`docker compose run --rm seller tokenizer --model <model>\`. If \`install.sh\` stops at the packaged seller's
  doctor, \`gyblos\` is still the old version: run the new one from
  \`app/gyblos-$version-<target>/bin/gyblos\` in your Gyblos home and repeat the install.
  Gyblos now counts their tokens with the public tokenizer instead of using the engine's count. Until you do, \`gyblos doctor\` reports \`TOKENIZER_UNAVAILABLE\`.
- The catalog model \`deepseek-v4.1-flash\` is now \`deepseek-v4.1-flash-1214\`. Change the model name in your
  offer, or \`gyblos config validate\` answers \`UNKNOWN_MODEL\`.
- Set \`max_concurrent_requests\` under \`[limits]\`, from 1 to 16, to choose how many requests your node answers
  at once. Without it, each offer answers one request at a time and different offers can answer together.
  Set it to 1 to answer one request in total.
- To connect a vLLM server you already run, follow https://docs.gyblos.com/en/sellers/vllm.

### Known limits

- [Interrupted sign-in renewal](https://github.com/Gyblos/gyblos-node/issues/1612). If your computer
  sleeps or disconnects after the server renews your session but before the app saves the reply,
  you may need to sign in with GitHub again using the same profile.
- [Automatic seller selection](https://github.com/Gyblos/gyblos-node/issues/1621). With many paid
  offers for one model, Auto can check your balance often enough to hit the Gyblos RPC limit.
  The app then uses the public Solana endpoint for five minutes. Reads may slow down or fail.
  You can choose a specific seller instead.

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

Going back to beta.18 or earlier is not supported once a payment journal holds more than 16 closed generations: those releases refuse such a journal. A seller on beta.18 or earlier also refuses a renewal past 16 generations before it takes a deposit, so update sellers before their buyers renew past 16 generations. Releases before beta.11 cannot read any renewed journal.

Going back to beta.19 is not supported for a buyer or seller once a payment channel has passed 128 questions or a
recharge was tried, or after many closed channels with the same seller: beta.19 refuses that journal. The buyer can recharge a channel on its own. Before going back, a
seller also has to remove \`thinking\`, \`max_concurrent_requests\` and any offer \`options\` from its
\`config.toml\`, and change \`deepseek-v4.1-flash-1214\` back to \`deepseek-v4.1-flash\`. A buyer has to remove
\`continue_budget_usdc\` unless \`when_exhausted\` is \`"continue"\`.

Some beta.19 settings make older releases refuse their config, so remove them before you go back:

- A seller on beta.18 or earlier refuses a node config that sets \`disable_thinking\` on an engine. Remove that line before starting the seller.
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
