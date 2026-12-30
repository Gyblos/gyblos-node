# Desktop wallet backup and restore

The desktop app keeps a protected wallet on this machine (see
[Desktop app](desktop.md#protected-local-wallet)). This page covers its portable
encrypted backup: what you can do with it, the file format, and how the host
keeps keys out of the renderer. It is contributor reference; the public
[desktop app guide](https://docs.gyblos.com/en/buyers/desktop-app) covers
installation and everyday use.

In short:

- The wallet starts locked, unless an existing wallet unlocks itself at startup
  (not while a plaintext key from an earlier version is still present; see the
  migration notes in `desktop.md`). Every action on this page needs it unlocked
  first; if it is still locked, use **Set up or unlock wallet**, which shows the
  native explanation. Status reads never consult the OS secret store, and the
  startup unlock is the only access at startup.
- The user-facing names are **recovery file** (the encrypted backup) and
  **recovery password** (the password that encrypts only that file).
- A new profile saves and checks a recovery file in the
  [first-run wallet gate](desktop.md#first-run-wallet-gate) before the app
  opens, unless the buyer confirms skipping it.
- The file goes to **Documents** as `gyblos-recovery-file.json` unless you
  choose **Change…**, which opens the native save dialog. The file is encrypted
  with your password before it is written. Saving reads the written file back in
  the same host call and checks that it recovers the current wallet.
- **Check a saved file** proves an earlier file and password recover the current
  wallet. The app remembers a passed check for the current address.
- **Restore backup** adds the backed-up wallet next to the current one; it never
  replaces it. **Use wallet** switches the active address. A restore that opened
  the wallet from its file counts as a checked recovery file.
- The recovery file does not carry open payment channels; see
  [Open payment channels](#open-payment-channels).
- The recovery file covers the key that pays sellers: the active wallet. **Add
  funds** shows its address with or without a checked recovery file; until a
  save, check or restore passes for it, **Billing** shows a reminder. Backup
  status is not a spending authorization, and the wallet summary's
  `fundingEnabled` field stays `false`.

> **Warning:** The password is the only way to open the file. If you lose the
> file or the password, this recovery route is gone, and nobody can recover it
> for you. Keep the file somewhere other than this machine.

## Save a recovery file

1. In **Billing**, open **Wallet details** and choose **Back up wallet**. The
   **Recovery file** dialog opens on **Save recovery file**.
2. **Save to** shows the destination folder. **Change…** opens the native save
   dialog to pick another folder or file name.
3. Enter a **Recovery password** of at least 12 characters and type it again.
4. Choose **Save recovery file…** and approve the native confirmation.

The app never replaces an existing file: if the name is taken it writes
`gyblos-recovery-file (2).json`, then `(3)` and so on. It then opens the file it
just wrote with the same password; a pass marks the wallet's recovery file
checked. If that check fails, the file stays and the app says "Saved, but it did
not open. Delete that file and save again." If the write fails, an incomplete
encrypted file may remain.

### Host path rules

- The host keeps the chosen destination and the last saved path only in memory
  for the session. They are never persisted (settings, onboarding marker,
  `localStorage`) and never go into diagnostics, telemetry, receipts or error
  messages.
- No absolute path crosses IPC. The `desktop:wallet-backup-location` channel
  (`read` or `change`) returns only host-built display labels: the folder name
  (`Documents`), and after a passed save the parent folder plus file name
  (`Documents/gyblos-recovery-file.json`). The home folder shows as
  `Home folder` and a drive root as `Selected folder`; the preload rejects
  anything that looks like an absolute path.
- **Learn more** in the gate calls the action-only `desktop:wallet-guide`
  channel. The host opens its own `WALLET.GUIDE_URL` constant with
  `shell.openExternal`, after the sender, main-frame and arity checks; it takes
  no argument, records nothing and ignores open failures.

## Check a saved file

1. In the same dialog, choose **Check a saved file**.
2. Enter the recovery password.
3. Choose **Open recovery file…** and select the saved file.

The app reads the file with a size bound, refuses directories and symlinks, and
checks that authenticated decryption recovers the current address. It does not
replace the installed wallet. A wrong password, an altered file, a different
wallet and inaccessible storage each return a fixed failure status without
details.

## Restore a wallet

1. In **Wallet details**, choose **Restore backup**.
2. Choose **Choose recovery file…**, select the file and check its name. Enter
   its **Recovery password** and choose **Restore wallet**. In Settings, the
   original wallet and active selection stay unchanged.
3. Choose **Use wallet** on the restored wallet to make it the active address.
   The local buyer moves to it while it has made no payment; see
   [Paying wallet](desktop.md#paying-wallet).

A restore marks the restored wallet's recovery file checked once the file and
password have opened that wallet and the app has read the installed copy back
with the same address. A restore that stops before that point marks nothing, and
neither does adding a raw key (`adopt`) or choosing a file whose wallet is
already on the device. If a later step fails or the app closes after the check
is recorded, for example while it moves the local buyer's previous key, the
wallet stays installed and marked, because its file did open it. If the app
closes before that, or the check cannot be recorded, the restored wallet stays
usable and the **Billing** reminder stays.

Wallets restored by an earlier version keep the reminder. Nothing on disk proves
how such a wallet arrived: its record has the same form as an adopted key, and
the `restored` setup marker names no address. **Check a saved file** with the
original file clears it. Backup requests carry the displayed address, and a
stale address is refused before any file dialog opens.

## Open payment channels

The recovery file holds only the wallet key. The channel records stay in the
buyer home that opened the channels (`gyblos-desktop`), and nothing rebuilds
them from the wallet. The app finds the wallet's channels on the network only to
count their deposits in **USDC in open channels** and **Total USDC**
([ADR 0092](adr/0092-wallet-channels-from-the-network.md)). A wallet restored on
another machine lists none of them in **Billing → Channels** and cannot use or
close them there: that is not part of [recovery](recovery.md).

- Before changing machines, choose **Close** and then **Close channel** on each
  open channel in **Billing → Channels**, and keep the app open until each one
  shows **Returned …** or **Closed, all used**. When the seller does not answer,
  the wallet requests the close on chain, pays the network fees in SOL, and the
  deposit returns after the grace period (15 minutes by default).
- Otherwise keep the old machine with its `gyblos-desktop` and `gyblos-wallet`
  folders. Open the app on it with the same wallet active and some SOL, and
  leave it open until no channel is left open. **Close** is offered until the
  channel ends; from ten minutes after that, the app starts the same on-chain
  close by itself.
- When the seller closes the channel, the unspent deposit returns to the wallet
  address, so any machine with that wallet sees it. An online seller closes it
  when it ends.
- When the seller is gone for good, only the home that opened the channel can
  recover the deposit: with **Close**, with **Recover deposit**, or by itself
  once the channel has ended. The app takes the facts the on-chain close needs
  from the channel record, not from the chain.

## File format (version 1)

The Node-only codec `@gyblos/desktop/wallet-backup` seals Ed25519 PKCS8 key
material. It has no filesystem operations. `open` returns the key only after
authenticated decryption and a match with a caller-supplied expected address;
the internal `recover` operation derives the address after authentication
instead.

A file is compact UTF-8 JSON with exactly these fields: `format`, `version`,
`kdf`, `cipher`, `keyFormat`, `salt`, `nonce`, `ciphertext`, `tag`. Field order
does not matter. Duplicate keys, alternate JSON spellings, unknown fields or
profiles, invalid base64 and excessive sizes are refused before any key is
derived. Canonical values and limits live in
[`constants.ts`](../apps/desktop/src/wallet/backup/constants.ts).

| Part            | Value                                                                                                       |
| --------------- | ----------------------------------------------------------------------------------------------------------- |
| Key derivation  | scrypt N=131072, r=8, p=1 (128 MiB), with a 192 MiB memory ceiling and one operation per codec instance     |
| Cipher          | AES-256-GCM, random 16-byte salt, random 12-byte nonce, 16-byte tag                                         |
| Associated data | A fixed-order JSON array of format, version, KDF, cipher, key format, salt and nonce                        |
| Plaintext       | The original DER private key, not the machine-specific local ciphertext                                     |
| Password        | Exact UTF-8 bytes, 12 to 1024 bytes, no normalization or trimming. The length bound is not a strength check |

No plaintext is returned before authentication completes. The primitives are
[Node crypto](https://nodejs.org/docs/latest-v24.x/api/crypto.html), and the
scrypt cost matches one of
[OWASP's listed configurations](https://cheatsheetseries.owasp.org/cheatsheets/Password_Storage_Cheat_Sheet.html#scrypt).
The format has had no independent cryptographic audit.

## Host boundary

The host reads a bounded encrypted snapshot after native selection. Only the
file name reaches the renderer. Changing files, leaving the form, successful
import or shutdown clears the snapshot. The renderer never receives a wallet
key, directory path, backup contents or decrypted material through this flow. On
an empty installation the host restores directly into the absent destination
after local confirmation. It never creates an intermediate identity.

- The bridge accepts only bounded requests from the main window's current main
  frame. The startup window renders only the loader and cannot perform wallet
  actions.
- Public reads return only the session snapshot; they never decrypt or open a
  native dialog. Explicit unlocking is coalesced, including with a startup
  unlock still waiting on the OS. Restore, select, backup and copy run one at a
  time, and a locked wallet refuses them without unlocking.
- Quitting cancels pending work and waits only for work already started: an
  approval, protected preparation, a native file dialog, or a backup or restore.
  An unused wallet never delays it. A write that already started may finish with
  its encrypted file retained, but it reports cancellation, not success, and the
  main window does not appear afterward.
- Passwords are never persisted or logged. Native confirmation is consent, not
  biometric authentication or malware protection.

## Restore into an absent destination

`@gyblos/desktop/wallet-restore` is the Node-only restorer the host calls for
**Restore backup**. It authenticates the v1 format and derives the address from
the recovered key; `codec.open` still requires an expected address. Its
`install(secret)` entry runs the same steps for a raw key, which is how a
migrated buyer key joins the wallet library.

- It refuses any existing destination: a wallet directory, an empty directory, a
  file, a symlink or interrupted state. It never reads existing wallet keys,
  deletes a directory or replaces another wallet.
- Authentication and a local protection round trip happen before it reserves the
  destination exclusively. Wallet creation after approved access and restoration
  share that claim, so one wins and the other refuses.
- The recovered key is re-encrypted with the destination's OS protection,
  written by exclusive file creation, and reloaded through a read-only loader
  that cannot create a replacement identity.
- Success returns only the public address and status, with both flags `false`.
  The previous installation's remembered verification is not copied.
- Cancellation before the claim installs nothing. Cancellation or failure after
  it returns `RECOVERY_REQUIRED` and keeps the encrypted record or directory
  marker for inspection. The restorer performs no rollback, stale-marker removal
  or retry. Only approved unlock, or a creation discarding its own claim before
  any record exists, removes an empty `wallet-v1` directory at the wallet root.
- Filesystem errors are sanitized, and the restorer runs one operation at a
  time.

## Remembered verification

After an authenticated saved-file check, the host rereads the current protected
wallet and atomically stores a separate OS-encrypted metadata record. It holds
only the address, a verification schema version, the backup format and version,
and a domain-separated HMAC-SHA256 tag keyed by the current wallet key. It never
holds the password, the file path, the backup or the private key. Equivalent
PKCS8 encodings are accepted when they derive the current address.

The app revalidates the record on the first approved access after a restart and
after each wallet operation. Opening a page or polling status never touches the
protected store. Missing, malformed, oversized, altered, wrong-wallet,
unsupported-version or inaccessible metadata means unverified. Invalid metadata
is kept until a successful check replaces it. POSIX storage must be private.

Saving a file or restoring a wallet does not create this record, and a failed
check does not erase an earlier valid one. A rename already started at quit may
finish, and its valid record may remain. The record shows that a check passed
once; it does not prove that a usable backup still exists.

## Validation

The manual `Desktop platforms` workflow
(`.github/workflows/desktop-platforms.yml`) creates fresh unfunded encrypted-key
fixtures on macOS and Linux. Each system reads both, reconstructs the same
address, stores it in a fresh injected synthetic store, and reads it back with a
new wallet service. Only encrypted disposable fixtures and public expected
addresses are uploaded, with one-day retention. No real keys, user passwords or
operational state take part.

This proves the bytes are portable and the identity survives. It does not prove
real Keychain or Linux secret-store behavior, or an operational restore.

## Limits

- Native scrypt cannot be interrupted. Cancellation refuses to publish a result,
  but an in-flight derivation runs to completion.
- Buffers are cleared where possible; JavaScript strings, including the
  password, cannot be reliably erased.
- OS encryption protects stored data, not a compromised app or user account.
