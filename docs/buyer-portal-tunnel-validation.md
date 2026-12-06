# Desktop portal tunnel validation runbook

This is the repeatable operator runbook for validating the desktop app's managed
Cloudflare tunnel with a real named tunnel. It is an operational procedure, not
a user guide. Execute it only with explicit authorization: it needs a real
Cloudflare account, a real domain and tunnel token, the network, and a native
desktop run. Use a dedicated test machine or OS account with no existing Gyblos
wallet, buyer keys, conversations or production tunnel you need to keep.

The runbook verifies behavior; it does not authorize changing code during the
run. A failed check is a validation finding: stop, preserve the allowed
evidence, and file or update an issue before repeating it.

## Implementation facts to check against

- The public route must be Cloudflare → `http://127.0.0.1:4034` (the portal,
  which enforces delegated keys) → the desktop buyer upstream on
  `127.0.0.1:4033`. Never point the public hostname at `4033`.
- Renderer-visible remote-access states are exactly `off`, `starting`, `online`,
  `error` and `binary-missing`. Actions are exactly `status`, `enable`,
  `disable`, `retry` and `copy-url`. Only `enable` and `retry` may carry setup
  input.
- Opening the Sharing surface or polling `status` never starts the tunnel. An
  admitted `enable` or `retry` start from a non-live state returns in
  `starting`; duplicate live requests are idempotent and return the current
  state. Readiness is observed by later status polls. `inFlight` is `null` in
  this version.
- While `online`, `ready: false` means the live connector is reconnecting and
  the copyable URL is withdrawn until readiness returns. There is no automatic
  restart after failure and no automatic start when the app reopens.
- The remote-access IPC status shape contains only `state`, `url`, `inFlight`,
  `ready` and `draining`. The connector token must never appear there, in
  process arguments, logs or diagnostics.
- The setup pair is stored as `desktop-remote-access-v1.json` directly in the
  desktop profile. The tunnel supervisor also keeps its connector credential
  cache at `buyer-gateway/tunnel/connector-token` under the same profile. Both
  are private owner-only files; never commit their contents.
- The app downloads the pinned `cloudflared` artifact on first use and verifies
  its hash on later starts. A first run without the cached artifact needs
  internet access before it can even reach the connector readiness phase.
- Disable and application quit drain the portal before stopping the connector,
  then close the portal. New requests during draining receive
  `PORTAL_SHUTTING_DOWN`; a request already dispatched can finish and can count.
- The configured public URL is display/configuration state. The connector
  authenticates with the token and does not probe that public URL, so a validly
  formatted but wrong hostname can still show `online`; the external 401 check
  is therefore mandatory before keys are handed out.

## Prerequisites

1. A candidate checkout or release artifact whose exact commit is recorded. From
   the checkout, run `pnpm install --frozen-lockfile` and either
   `pnpm desktop:build` for a development-run validation or
   `pnpm desktop:package` for the packaged-app validation. Start the development
   artifact with `pnpm desktop:start`. Packaged artifacts are under
   `apps/desktop/dist/packages/`: open `Gyblos-darwin-arm64/Gyblos.app` on macOS
   or run `gyblos-desktop-win32-x64/gyblos-desktop.exe` on Windows. Do not use a
   smoke run: smoke uses a temporary profile and does not register the portal
   service.
2. A native macOS machine for the required run. Windows has its own checklist
   below. Use a test OS account or machine whose Gyblos profile may be written
   by this validation.
3. A Cloudflare account, an active test domain on Cloudflare, and a remotely
   managed named tunnel whose published application route is
   `http://127.0.0.1:4034`. Use a disposable test tunnel, not production
   sharing. Copy its connector token privately.
4. Network access to Cloudflare and the Gyblos network, plus at least one seller
   that can serve the chosen free model. Use a free model and a test key with
   limit `0` unless the validation explicitly authorizes paid traffic.
5. A second computer or independent network for external checks. A recipient
   tool supported by the buyer documentation must be available there or on the
   same machine as a separate client. Disable its automatic request and stream
   retries.
6. Before starting the app, confirm nothing else listens on TCP `4033` or
   `4034`. On macOS run `lsof -nP -iTCP:4033 -sTCP:LISTEN` and the same command
   for `4034`; on Windows use `netstat -ano | findstr :4033` and `:4034` and
   reconcile any PID before continuing.

The desktop profile directory is:

| System  | Profile                                        |
| ------- | ---------------------------------------------- |
| macOS   | `~/Library/Application Support/gyblos-desktop` |
| Windows | `%APPDATA%\gyblos-desktop`                     |
| Linux   | `~/.config/gyblos-desktop`                     |

## Evidence rules and format

Capture the minimum output that proves each check. Never commit or attach:

- connector tokens, delegated keys, operator tokens or file contents that hold
  them;
- prompts, model responses, chat text or raw HTTP response bodies to inference
  requests;
- raw connector, renderer or diagnostic logs;
- real endpoint addresses or hostnames. Use `<host>` in committed evidence.

A public URL is not a secret to recipients, but committed repository evidence
still does not carry endpoint addresses. If a failure output contains a token,
key or hostname, do not copy it; rotate the affected credential locally and
record only the failure class.

Use this evidence skeleton:

```text
commit:
platform/arch:
artifact (development build or package):
Cloudflare tunnel: <host> (test tunnel; token redacted)
happy path:
  state sequence:
  keyless GET /v1/models: status / authenticate / should-retry / error.code / never-sent field
  keyed GET /v1/models: status
  stream measurement: status / content-type / chunks / firstChunkMs / finalChunkMs / totalMs
  recipient tool and version / incremental output observed: yes-or-no
hygiene: argv / diagnostics / renderer status / file permissions
lifecycle: disable drain / quit / reopen / sleep-wake
failure drills: wrong URL / wrong token / revoked tunnel / offline
deviations and bugs filed:
```

## 1. Prepare the tunnel and app

1. In Cloudflare, confirm the test domain is active and the named tunnel has a
   published application route for the chosen hostname. The service URL must be
   exactly `http://127.0.0.1:4034`, with no path. Record the hostname only as
   `<host>` in evidence.
2. Start the desktop app in the dedicated test account. Complete its normal
   first-run setup with free models only. Do not restore or create a funded
   wallet for this run.
3. Open Portal Sharing. Before entering setup input, record the initial state.
   It must be `off`, and no tunnel or connector process may start merely from
   opening or polling the surface.
4. Enter the connector token and the bare HTTPS public origin `https://<host>`
   in the Sharing setup, then start sharing. The surface being validated may
   label these fields differently; the required input is still a token plus a
   bare public origin, with no trailing slash, path or `/v1`.

## 2. Happy path

1. Observe the state sequence `off` → `starting` → `online`. The first run may
   spend time downloading the pinned connector artifact. A transition past the
   desktop start timeout, or a silent return to `off`, is a failure. Record the
   visible state and, when possible, the exact IPC state.
2. While `online` and `ready` are true, copy the public Base URL from the app.
   It must be exactly `https://<host>/v1`; copying is an explicit action and
   must not expose the token.
3. From the second computer or independent network, run the keyless check,
   substituting the real host locally but recording it as `<host>`:

   ```sh
   curl -i "https://<host>/v1/models"
   ```

   Pass requires HTTP `401`, `www-authenticate: Bearer`,
   `x-should-retry: false`, JSON `error.code` equal to `PORTAL_UNAUTHORIZED`,
   and `gyblos_never_sent: true`. A `200` without credentials is a critical
   failure: stop sharing and do not continue until the route is corrected. A
   Cloudflare error page or `5xx` means the connector, route or app state is
   wrong; it is not proof of portal authentication.

4. Create one test delegated key with limit `0` in the app. Put it in a shell
   variable through a hidden prompt or local secret mechanism, never in the
   command line. Check the keyed route:

   ```sh
   node --input-type=module -e "const r = await fetch(process.env.PUBLIC_BASE_URL + '/models', { headers: { authorization: 'Bearer ' + process.env.GYBLOS_API_KEY } }); console.log(r.status)"
   ```

   Set `PUBLIC_BASE_URL` to `https://<host>/v1` and `GYBLOS_API_KEY` through a
   hidden prompt or private environment mechanism. The key is not in the Node
   process arguments; record only the printed status.

   Pass requires `200`. Record only the status.

5. Measure streaming through the named tunnel. Set `PUBLIC_BASE_URL` to
   `https://<host>/v1` and `GYBLOS_API_KEY` locally, choose an available free
   `MODEL`, and run this measurement from the recipient environment. It prints
   timing metadata only, never prompt or response content:

   ```sh
   node --input-type=module - <<'NODE'
   const started = performance.now();
   const response = await fetch(`${process.env.PUBLIC_BASE_URL}/chat/completions`, {
     method: 'POST',
     headers: {
       authorization: `Bearer ${process.env.GYBLOS_API_KEY}`,
       'content-type': 'application/json',
     },
     body: JSON.stringify({
       model: process.env.MODEL ?? 'qwen3-0.6b',
       stream: true,
       messages: [
         {
           role: 'user',
           content:
             'Write a long numbered list of short facts about tunnels, at least eighty items.',
         },
       ],
     }),
   });
   const chunks = [];
   if (response.body) {
     const reader = response.body.getReader();
     for (;;) {
       const { done, value } = await reader.read();
       if (done) break;
       chunks.push({ at: performance.now() - started, bytes: value.byteLength });
     }
   }
   const totalMs = Math.round(performance.now() - started);
   console.log(JSON.stringify({
     status: response.status,
     contentType: response.headers.get('content-type'),
     chunks: chunks.length,
     firstChunkMs: chunks.length ? Math.round(chunks[0].at) : null,
     finalChunkMs: chunks.length ? Math.round(chunks.at(-1).at) : null,
     totalMs,
   }));
   NODE
   ```

   Pass requires status `200`, a `text/event-stream` content type, at least two
   body chunks, and `firstChunkMs` no later than half of `finalChunkMs`. If the
   whole answer finishes too quickly to judge, repeat with a longer output. If
   the first chunk arrives only when the response ends, streaming is buffered or
   broken even if the final body is complete; record the timings as a failure.
   Quick tunnels are not acceptable for this check.

6. Configure one real recipient tool with the same public Base URL and limited
   key, with automatic retries disabled. Ask for a long synthetic answer and
   observe that its text appears incrementally. Record the tool, version and
   yes/no observation, never the prompt or answer.
7. Stop sharing only after the lifecycle drills below. Do not hand the test key
   to anyone outside the validation. Revoke it when the run ends.

## 3. Hygiene checks

Run these while sharing is online, and again after one failure drill.

1. **Process arguments.** On macOS inspect the connector and utility processes:

   ```sh
   ps -axo pid,ppid,args | grep -E 'cloudflared|buyer-service' | grep -v grep
   ```

   On Windows use PowerShell:

   ```powershell
   Get-CimInstance Win32_Process |
     Where-Object { $_.CommandLine -match 'cloudflared|buyer-service' } |
     Select-Object ProcessId, ParentProcessId, CommandLine
   ```

   The token must not appear in any argument. Inspect locally; record only
   pass/fail because a failing output could contain the token.

2. **Renderer state.** From the candidate checkout, run the deterministic bridge
   and storage tests:

   ```sh
   node --import tsx --test tests/desktop-remote-access-model.test.ts tests/desktop-remote-access-storage.test.ts
   ```

   Pass requires all tests to pass. They prove the IPC status schema has only
   `state`, `url`, `inFlight`, `ready` and `draining`, setup fields are admitted
   only for `enable`/`retry`, and stored setup contains no renderer state.
   Record the exact counts. Do not use DevTools as required evidence.

3. **Diagnostics and logs.** Search only app-controlled diagnostic/log output
   under `buyer-gateway` for the token. The owner-only pair file and connector
   credential cache are expected secret stores; exclude both from the search.
   `cloudflared` output must not be copied into diagnostics. On macOS the
   diagnostic directory is
   `~/Library/Application Support/gyblos-desktop/buyer-gateway/diagnostics`; in
   Bash, use this local check, which prints only `TOKEN-FOUND` or
   `TOKEN-NOT-FOUND`:

   ```bash
   node --input-type=module - <<'NODE'
   import { readFileSync, readdirSync } from 'node:fs';
   import { join } from 'node:path';
   const home = process.env.HOME;
   const token = readFileSync(join(home, 'Library/Application Support/gyblos-desktop/buyer-gateway/tunnel/connector-token'), 'utf8').trim();
   const dir = join(home, 'Library/Application Support/gyblos-desktop/buyer-gateway/diagnostics');
   const found = readdirSync(dir).some((name) => readFileSync(join(dir, name), 'utf8').includes(token));
   console.log(found ? 'TOKEN-FOUND' : 'TOKEN-NOT-FOUND');
   NODE
   ```

   On Windows use this quiet literal PowerShell search so the token is not in
   the command line or output:

   ```powershell
   $root = "$env:APPDATA\\gyblos-desktop\\buyer-gateway"
   $token = [IO.File]::ReadAllText("$root\\tunnel\\connector-token").Trim()
   $found = Select-String -SimpleMatch -Quiet -ErrorAction SilentlyContinue `
     -Path "$root\\diagnostics\\*" -Pattern $token
   if ($found) { 'TOKEN-FOUND' } else { 'TOKEN-NOT-FOUND' }
   Remove-Variable token, found
   ```

   Any `TOKEN-FOUND` result is a failure; do not copy the matching file or line.

4. **Private files.** On macOS check the pair file and credential cache modes:

   ```sh
   stat -f '%Lp %N' \
     "$HOME/Library/Application Support/gyblos-desktop/desktop-remote-access-v1.json" \
     "$HOME/Library/Application Support/gyblos-desktop/buyer-gateway/tunnel/connector-token"
   ```

   Both must be `600`, and their containing private directories `700`. On
   Windows inspect the same two files with `icacls`; allow only the test user,
   SYSTEM and Administrators. Never copy file contents into evidence.

5. **Clipboard.** Copy the public Base URL through the app's explicit copy
   action. It must contain only the URL ending in `/v1`, never the token.

## 4. Lifecycle checks

1. **Disable drains.** Start a long streamed request through the public route,
   then choose stop sharing while it is still arriving. During draining, a new
   keyless request to `/v1/models` must receive HTTP `503` with
   `PORTAL_SHUTTING_DOWN` rather than `401`; the in-flight stream should be
   allowed to finish. When teardown completes, the state must be `off`, the
   copyable URL absent, and the connector process gone.
2. **Quit ends the tunnel.** Re-enable sharing and confirm `online`. Quit the
   app normally. The connector process must exit and the public keyless check
   must stop returning the portal's `401` response. Record what Cloudflare shows
   for tunnel health, but do not treat the dashboard alone as proof.
3. **No automatic start.** Reopen the app. Sharing must start in `off`; opening
   or polling the surface must not start the tunnel. The saved pair may be used
   only after an explicit enable action.
4. **No automatic restart.** While online, terminate only the connector process
   or wait for a connector failure in a failure drill. The app must surface
   `error` or reconnecting readiness honestly; it must not silently spawn a new
   connector without an explicit retry.
5. **Sleep and wake.** With sharing online, sleep the machine long enough for
   network connections to drop, then wake it. Record the app state, readiness,
   process state and the external keyless result before any manual action. The
   public documentation says sharing is unavailable while the computer is asleep
   and may reconnect when it wakes. Record exactly what happens before any
   manual action; do not treat either automatic reconnection or continued
   unavailability as a failure by itself while the product decision is pending.
   A state that claims `online` while the public route remains dead is a
   finding, as is any mismatch with the in-app copy then under test.

## 5. Failure drills

Restore a working saved pair after each drill and verify `error` retry returns
to `online` before starting the next one. Never clear locks, delete state or
edit files to make a drill pass.

1. **Malformed public URL.** Try a value that is not a bare HTTPS origin, such
   as an `http:` URL, a URL with a trailing slash, or one ending in `/v1`. Pass
   requires rejection at the input/IPC boundary with honest UI feedback, no
   launch, no state transition to `starting`, and no overwrite of the saved
   pair. Retry with the correct origin.
2. **Validly formatted but wrong hostname.** Enter a bare HTTPS origin that is
   not the tunnel's published hostname. Because the connector does not probe the
   configured public URL, the app can still report `online`; that is an
   implementation limitation, not a pass. The required defense is the external
   keyless check: it must not return the portal `401` at that wrong origin. If
   it does return `401`, the hostname is not wrong or the route is
   misconfigured. Record this limitation explicitly and never hand out keys on
   application state alone.
3. **Wrong token.** Enter a syntactically valid token that does not belong to
   the tunnel. Pass requires a bounded failure into `error` (or `binary-missing`
   only when artifact acquisition is the actual failure), no `online` state, no
   token in diagnostics or process arguments, and working manual retry after
   entering the correct token. Connector readiness can take tens of seconds to
   fail; do not kill the app early unless recording a timeout finding.
4. **Revoked tunnel.** Return to `online`, then disable sharing. Rotate or
   revoke the test tunnel token in Cloudflare and retry the saved old token.
   Choose Cloudflare's “Also disconnect existing replicas” option or perform the
   equivalent connection cleanup; stopping only the local connector does not
   disconnect another live replica. Pass requires failure to reach `online` with
   the old token, an honest error state, successful retry only after a valid
   token is supplied through the app setup path, a fresh external 401 check, and
   rotation of every key used through the affected tunnel. Restore a valid test
   token afterward.
5. **Machine offline.** With the connector artifact already cached, disable
   sharing, disconnect the machine from all networks, and retry. Pass requires a
   bounded honest failure, no `online` state and working retry after the network
   returns. Repeat once on a fresh test profile with no cached artifact if
   acquisition behavior is in scope: artifact download failure is classified as
   `binary-missing` by the implementation, so record whether the visible copy is
   honest for an offline first run.

## 6. Platform matrix

| Platform    | Required validation                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                  |
| ----------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| macOS arm64 | Full runbook on a native machine: build or package, happy path, streaming measurement, recipient tool, hygiene, lifecycle and all failure drills. This is the required execution platform.                                                                                                                                                                                                                                                                                                                                                                                                                                                                           |
| Windows x64 | Native Windows, not WSL: packaged app startup; setup pair ACL; process command lines; happy path; streamed request; disable/quit/reopen; wrong token and offline retry. Also test crash cleanup: after an abrupt app or connector loss, check whether a `cloudflared` process remains. Windows cleanup is best effort; if Cloudflare still shows the connector online or the process remains, disable the published route and terminate only the matching remaining connector in Task Manager before reusing the portal port. Until then, a new listener on that port could receive forwarded traffic and keys. Record this documented limitation and any deviation. |
| Linux x64   | Not required for this validation round. If run, record it as supplemental evidence and apply the same privacy rules.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                 |

## 7. Completion criteria

A run passes only when every required macOS row is pass or an explicit
environmental limitation is recorded, all critical authentication checks pass,
streaming is measured rather than assumed, token hygiene passes, and lifecycle
behavior matches the documented expectations. A skipped native case proves
nothing. Any wrong port exposure, keyless `200`, token leak, silent retry,
automatic start/restart, unexpected persistence after quit, or committed secret
is a release-blocking finding.
