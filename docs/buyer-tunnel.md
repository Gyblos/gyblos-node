# Named Cloudflare tunnel for a buyer

Start an authenticated buyer first. The tunnel command runs its own loopback
portal, so stop any separately managed portal using the same home before
starting it. Gyblos downloads a pinned cloudflared release on first use, checks
the SHA-256 of the executable on subsequent starts, and supervises the connector
while the command runs. Quick tunnels do not support the streaming clients this
path serves.

1. In your Cloudflare account, create a remotely managed Cloudflare Tunnel for a
   domain you control. In its published application routes, point the chosen
   hostname at the HTTP service `http://127.0.0.1:4034`. Substitute the port
   supplied to `--port` if you change it. The authenticated buyer listens on
   4031 by default. A desktop buyer uses 4033. The published route must point to
   the portal port. Sending it directly to the buyer bypasses portal controls.
2. Provide the connector token once in `GYBLOS_CLOUDFLARE_TUNNEL_TOKEN` through
   a private environment or a hidden shell prompt. Keep the token out of
   terminal commands, shell history and service arguments. In Bash, use
   `read -rs -p 'Cloudflare tunnel token: ' GYBLOS_CLOUDFLARE_TUNNEL_TOKEN` and
   then `export GYBLOS_CLOUDFLARE_TUNNEL_TOKEN`. Paste only the token from the
   dashboard. On subsequent starts Gyblos uses the private saved copy. Supplying
   a replacement updates it.
3. Run `gyblos buyer tunnel start --public-url https://portal.example.com` in
   the foreground, substituting the HTTPS origin you configured. Add
   `--upstream-port 4033` for the desktop buyer. Use
   `gyblos buyer tunnel status --json` from another terminal. The connector's
   local readiness probe confirms a connection to Cloudflare. The public URL in
   status is the operator's configured origin. Check your DNS and published
   route independently if it cannot reach your portal.
4. Before handing out any key, request `GET /v1/models` at the public origin
   without credentials from another computer or network. Require HTTP 401 and
   JSON `error.code` `PORTAL_UNAUTHORIZED`; anything else means stop sharing and
   fix the route. Recipients then use the public origin followed by `/v1` and
   their own limited buyer API key. The tunnel credential is for running the
   connector and stays with the operator.
5. Run `gyblos buyer tunnel stop` from another terminal using the same home, or
   interrupt the foreground process. The portal drains before the connector
   stops. Stopping the tunnel preserves the buyer, delegated keys and saved
   connector token.

## Desktop supervision

The desktop app uses the same pinned artifact acquisition, readiness evidence,
connector guardian and drain ordering. It stores the configured public origin
and connector token together in one owner-only remote-access state file, using
the shared temporary-write-then-rename primitive so a retry never reads half of
a replacement pair. The desktop does not implement tunnel routing itself: the
buyer-owned desktop utility executable starts the loopback portal, then launches
the connector worker with the connector token in its environment. The token
never appears in process arguments, replies, status or diagnostics. Cloudflared
output is not copied into diagnostics.

The desktop remote-access IPC boundary accepts only `status`, `enable`,
`disable`, `retry` and `copy-url`. `enable` and `retry` may carry a bounded
connector token and a bare HTTPS public origin; the other actions carry no setup
fields. Renderer-visible state is one of `off`, `starting`, `online`, `error` or
`binary-missing`; opening the surface or polling status never starts the tunnel.
An admitted `enable` or `retry` start from a non-live state returns after the
host enters `starting`; duplicate live requests are idempotent and return the
current state. Readiness, success and failure are observed through later status
polls. A retry without setup input uses the saved origin and credential pair as
a whole. While `online`, a false readiness observation means the live connector
is reconnecting and the copyable URL is withdrawn until readiness returns. The
desktop v1 does not expose a live in-flight count, so that field is null. There
is no automatic restart. A failed start stays visible until the owner retries.
Copying the URL is an explicit host action.

The utility process owns shutdown ordering. On disable or application quit it
drains the portal before stopping the connector guardian, then closes the
portal. The tunnel is not always-on: it ends when the app, the utility process
or the machine session ends. macOS behavior is covered by synthetic tests;
native Windows cleanup and real Cloudflare reachability remain operator
verification steps.

Use the normal stop command or interrupt the foreground CLI to drain the portal.
On macOS and Linux the guardian and connector inherit a descriptor for the
portal’s loopback listener. Only the supervising CLI or desktop utility serves
requests on it. If that supervisor is forcibly killed (for example, by an
out-of-memory kill), forwarding stops and the port stays reserved while the
guardian terminates the connector. The OS releases the reservation when the last
holder exits.

After abrupt CLI loss or an unconfirmed connector stop, status can report
`TUNNEL_STATE_UNAVAILABLE`. Disable the published route and confirm that the
connector has exited before restarting. A stop request targets the current
supervisor. If a replacement stops before becoming ready, its stop command can
succeed while status still reports the previous uncertainty. The Windows crash
limitation is described below.

Foreground notices are best effort. A blocked output consumer can miss a notice.
Use a second terminal for `tunnel status` or `tunnel stop`. Heartbeat and normal
stop were verified with a synthetic stalled sink on macOS. Native Windows
slow-reader behavior is **UNVERIFIED**.

On macOS and Linux, if the connector's guardian exits abruptly while the CLI is
running, the CLI terminates the isolated connector process group. On Windows the
CLI attempts to identify and terminate the matching child, but cannot guarantee
cleanup after a crash. If the Cloudflare dashboard still shows the connector
online after a crash, disable the published route and stop the remaining
connector in Task Manager before reusing the portal port. Until then, a new
listener on that port could receive forwarded traffic and API keys.

Sharing: requests through this portal pass through this computer. You can
technically read their prompts and responses. Tell the people you give a key to.

Gyblos records and displays structural counts, spending per key and flags. It
never records prompts or responses at the portal.

Sharing: the tunnel provider ends the encrypted connection before this computer,
so it can technically see this traffic, including the API keys clients send.

If the connector token leaks, stop sharing, rotate it in Cloudflare with “Also
disconnect existing replicas” (or the equivalent connection cleanup), replace it
only through the app setup/update path or the CLI's private token input, and
verify the external unauthenticated 401 again before use. Rotate keys used
through the affected tunnel. Caddy on your own server lets you terminate TLS
yourself. The URL appears in explicit operator status. Ordinary output omits the
token, public URL and raw connector logs.

The private tunnel directory lives under `buyer-gateway/tunnel` in the Gyblos
home. A running instance owns its status and lock. The stop command addresses
that instance and never signals an arbitrary saved PID. A missing token, unsafe
private state, bad artifact checksum, unavailable upstream, occupied portal port
or failed connector makes startup fail. Check the upstream with
`gyblos buyer portal status` only when inspecting an already running portal. If
the connector never becomes ready, check the named tunnel, current token and
outbound connectivity in the Cloudflare dashboard. A direct Caddy deployment
removes the tunnel provider from the traffic path.

[Cloudflare run parameters](https://developers.cloudflare.com/cloudflare-one/networks/connectors/cloudflare-tunnel/configure-tunnels/run-parameters/)
·
[Pinned connector release](https://github.com/cloudflare/cloudflared/releases/tag/2026.12.0)

For direct HTTPS on the operator’s VPS, see the
[Caddy deployment reference](buyer-portal-caddy.md). For the authorized
real-tunnel validation procedure, see the
[desktop tunnel validation runbook](buyer-portal-tunnel-validation.md).
