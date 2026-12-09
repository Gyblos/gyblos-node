# ADR 0006: Install desktop updates in place from the verified release

- Status: Accepted
- Date: 2026-12-09
- Owners: Gyblos maintainers
- Supersedes: [ADR 0005](0005-desktop-update-policy.md)

## Context

The status bar's update notice opened the release page in the browser. The buyer
then downloaded the disk image and moved Gyblos into Applications by hand. The
founder asked for the app to update itself: the buyer presses Update once,
watches the download, and presses Restart app once.

## Decision

- Pressing Update downloads the release archive for the buyer's platform from
  GitHub release assets only. Redirects are followed only to GitHub's asset
  hosts.
- The archive's SHA-256 must match the release's `.sha256` file. On macOS, the
  staged bundle must match the bundle identifier, the release version, the
  Developer ID requirement for team `4C8PN44PYA` and Gatekeeper before anything
  is replaced.
- Nothing is installed until the buyer presses Restart app. That closes Gyblos,
  replaces `/Applications/Gyblos.app` with the verified bundle, keeps the
  previous bundle until the swap succeeds, and opens the new version.
- A download or check that fails leaves the installed app unchanged and says so.
- Until Linux and Windows have their own in-app install, their button keeps
  opening the release page on GitHub.

## Consequences

- The `.sha256` file comes from the same release, so it detects corruption and a
  mismatched file. The signing identity check is what ties the bundle to the
  publisher.
- The in-app install needs Gyblos to run from `/Applications` and that folder to
  be writable by the account. Otherwise the app shows the manual step; it does
  not ask for an administrator password.
- If Gyblos stops during a download, a hidden `.Gyblos-update-*` folder can stay
  in Applications until it is removed by hand.
- Update checks still go to the GitHub API; the download happens only after the
  press.
