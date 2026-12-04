# Sharing a buyer with trusted people (interim)

**Status: interim operator procedure.** This page explains how a buyer's owner
can let a few trusted people, or their own other machines, use their buyer
before the buyer gateway exists. It needs no product change. The buyer gateway,
a public edge that is being designed as post-launch work, replaces this
procedure when it ships.

The safe interim path has two parts:

- **Private network access:** the recipient reaches the owner's buyer through a
  private network link (Tailscale or SSH), never through a public address.
- **A delegated key per person:** each recipient gets their own `gyb_` key with
  a low lifetime limit, which the owner can revoke at any time
  ([buyer API keys](buyer-api-keys.md)).

## Warnings first

- **Never expose the buyer port.** The buyer listens on `127.0.0.1` only, on
  port `4033` for the desktop app's buyer and `4031` for `gyblos buyer start`.
  That is deliberate. Do not change the bind address, forward the port on a
  router, put a reverse proxy (nginx, Caddy, Traefik) in front of it, or point a
  tunnel (ngrok, Cloudflare quick tunnels, Tailscale Funnel) at it.
- **The `Host` and `Origin` checks are not authorization.** The buyer answers
  `421` to any request whose `Host` is not a loopback address with its own port,
  and refuses any request with an `Origin`
  (`packages/runtime/src/loopback-host.ts`). These checks stop DNS-rebinding and
  browser attacks. A proxy that rewrites `Host` to `127.0.0.1` defeats them, and
  then everything on the port becomes reachable, including the owner's control
  routes under `/v1/gyblos/` (key management, reconciliation, status), which
  only the operator token protects.
- **Never share a buyer started with `gyblos buyer free`.** It has no operator
  token, so every caller that reaches its port is treated as the owner: no key
  is checked and no limit applies. Share only a buyer that has an operator
  token: the desktop app's buyer, or `gyblos buyer start`. To share free models
  only, create a key with a limit of `0`.
- **Never give anyone the operator token**, which the desktop app calls the
  **Private buyer connection key**. Only delegated `gyb_` keys are for other
  people.
- **Disclose what the recipient is trusting.** The recipient's prompts and
  responses pass through the owner's buyer, on the owner's computer, as well as
  through the seller that answers. Tell each recipient so.

## Why these recipes keep the buyer's checks intact

Both recipes carry raw TCP from a port on the recipient's own loopback to the
buyer's loopback port. The recipient's tool connects to `127.0.0.1` on its own
machine, so the buyer receives the same `Host` value as from a local client, and
none of its checks is bypassed.

**Use the same port number on both ends.** The buyer accepts only a `Host` that
names its own port, so the recipient's local port must be the buyer's port:
`4033` for a desktop buyer, `4031` for a CLI buyer. A recipient who runs their
own Gyblos desktop app on `4033` must quit it while using a shared desktop
buyer.

**Tailscale Serve in HTTP mode does not work, and must not be worked around.**
`tailscale serve` with an HTTP target forwards the tailnet host name as `Host`,
so the buyer answers `421`. Use the raw TCP mode below.

## Before you start (owner)

1. Run a buyer that has an operator token:
   - the desktop app, whose buyer uses port `4033`; or
   - `gyblos buyer start`, which uses port `4031`.
2. For paid models, keep the desktop wallet unlocked; until it is unlocked, paid
   requests fail with `PAID_BUYER_PAYER_LOCKED` before anything is sent.
3. Keep the computer awake and the buyer running while others use it. Sharing
   stops when the buyer stops.

### Create one key per person

In the desktop app:

1. Open **Connections**.
2. Choose **Create your first API key** or **New API key**.
3. Enter a **Name** that identifies the person, and a low **Limit for this key**
   in the displayed asset. A limit of `0` allows free models only (**Free
   only**).
4. Choose **Create API key**, then copy the **API key**.
5. Send the key to that person over a private channel. The app can copy it only
   during the session that created it.

A key's limit cannot be raised; create a new key when someone needs more. A
buyer holds at most 32 keys. Never share one key between people: a key is the
only way to tell their spending apart and to cut off one person.

For a buyer started with `gyblos buyer start`, run
`gyblos buyer keys create "Recipient name" 5` while it is running and copy the
secret printed once; adjust the limit for that person. `gyblos buyer keys list`
shows the keys and `gyblos buyer keys revoke <key id>` revokes one. A buyer
connected in the desktop app can still use **Connections** instead
([desktop app](desktop.md#the-local-buyer)).

### Revoke a key

In **Connections**, open **Details** for the key, choose **Revoke key** and
confirm. The buyer stops accepting the key at once; its recorded usage and any
unresolved reservation stay. Also remove the person's network access (see each
recipe).

## Recipe 1: Tailscale (recommended for trusted people)

Tailscale gives both parties a private network with named identities. The owner
forwards one TCP port on their tailnet address to the buyer; the recipient runs
a local forwarder so their tool still talks to their own loopback.

### Owner

1. Install Tailscale and make sure the recipient can reach your machine: they
   are in your tailnet, or you share the machine with them from the Tailscale
   admin console.
2. Restrict who can reach the port. The default tailnet policy lets every member
   reach every port. Add a rule to your tailnet policy file that lets only the
   recipient reach the buyer port on your machine, for example:

   ```json
   {
     "action": "accept",
     "src": ["recipient@example.com"],
     "dst": ["owner-machine:4033"]
   }
   ```

   Replace `recipient@example.com` with the recipient's Tailscale login and
   `owner-machine` with your machine's name in the policy's `hosts` section (or
   its tailnet address), and keep your own access rules.

3. Forward the buyer port on your tailnet address as raw TCP:

   ```sh
   tailscale serve --bg --tcp=4033 tcp://localhost:4033
   ```

   Use `4031` in both places for a CLI buyer.

4. Check it with `tailscale serve status`. To stop sharing, run
   `tailscale serve --tcp=4033 off`, or `tailscale serve reset` if you serve
   nothing else.

### Recipient

The recipient forwards their own loopback port to the owner's tailnet address.
Replace `owner-machine` with the owner's MagicDNS name and `100.x.y.z` with its
tailnet IPv4 address.

macOS and Linux, with `socat`:

```sh
socat TCP-LISTEN:4033,bind=127.0.0.1,reuseaddr,fork TCP:owner-machine:4033
```

Windows, in an administrator PowerShell:

```powershell
netsh interface portproxy add v4tov4 listenaddress=127.0.0.1 listenport=4033 connectaddress=100.x.y.z connectport=4033
```

Remove it afterwards with
`netsh interface portproxy delete v4tov4 listenaddress=127.0.0.1 listenport=4033`.

Never listen on anything but `127.0.0.1`: a forwarder on `0.0.0.0` would share
the owner's buyer with the recipient's whole network. Connecting a tool straight
to the owner's tailnet address does not work: the buyer answers `421`.

## Recipe 2: SSH port forward (for operators and developers)

SSH suits an owner reaching their own buyer from another machine, and operators
already used to SSH. It works over any network that reaches the owner's SSH
server, including a tailnet.

### Your own machines

```sh
ssh -N -o ExitOnForwardFailure=yes -L 4033:127.0.0.1:4033 you@owner-host
```

Keep it running while you use the buyer. Use `4031` in all three places for a
CLI buyer. Never add `-g` or a bind address: the forward must listen only on the
recipient's loopback.

### Another person

Never give another person a shell on the owner's machine. On a Linux or macOS
owner machine, create a dedicated account with no login shell (for example
`/usr/sbin/nologin` on Linux, `/usr/bin/false` on macOS) and give each recipient
a line in that account's `~/.ssh/authorized_keys` that allows only this one
forward:

```text
restrict,port-forwarding,permitopen="127.0.0.1:4033" ssh-ed25519 AAAA... recipient-name
```

The recipient then runs the same command as above with that account:

```sh
ssh -N -o ExitOnForwardFailure=yes -L 4033:127.0.0.1:4033 gyblos-share@owner-host
```

To cut off one person, delete their line; to cut off everyone, disable the
account. Tailscale SSH policies decide who may log in as which user, not which
ports a session may forward, so do not use them to share with another person. On
a Windows owner machine, use the Tailscale recipe.

## What the recipient configures

| Setting  | Value                                                                               |
| -------- | ----------------------------------------------------------------------------------- |
| Base URL | `http://127.0.0.1:4033/v1` (`4031` for a CLI buyer), on the recipient's own machine |
| API key  | The `gyb_` key from the owner, sent as `Authorization: Bearer` or `x-api-key`       |

Check the connection:

```sh
curl "http://127.0.0.1:4033/v1/models" -H "Authorization: Bearer $GYBLOS_API_KEY"
```

Set `GYBLOS_API_KEY` to the key first. Listing models needs the key but does not
consume its limit.

Supported interfaces: OpenAI Chat Completions (`/v1/chat/completions`), OpenAI
Responses (`/v1/responses`), Anthropic Messages (`/v1/messages`, with
`/v1/messages/count_tokens`) and `/v1/models`. Because the Base URL is the same
loopback address on both machines, the owner can generate a tool configuration
in **Connections → Details → Connect a tool** and send it: it references
`GYBLOS_API_KEY` and never contains the key
([connect a coding agent](buyer-api-keys.md#connect-a-coding-agent)).

Errors the recipient may see:

| Answer                               | Meaning                                                                                |
| ------------------------------------ | -------------------------------------------------------------------------------------- |
| Connection refused                   | The local forwarder, the owner's forward or the owner's buyer is not running           |
| `421` with an empty body             | The tool is not connecting to `127.0.0.1` with the buyer's port number                 |
| `401` `PAID_BUYER_UNAUTHORIZED`      | The key is wrong, mistyped or revoked                                                  |
| `400` `BUYER_KEY_LIMIT_REACHED`      | The key's lifetime limit cannot cover the request; nothing was sent. Ask for a new key |
| `403` `BUYER_KEY_REVOKED`            | The key was revoked while the request waited; nothing was sent                         |
| `403` `BUYER_KEY_EXPIRED`            | The key reached its fixed expiry; nothing was sent                                     |
| `BUYER_KEY_NEEDS_REVIEW`             | The owner must review a payment; stop retrying until they do                           |
| `PAID_BUYER_PAYER_LOCKED`            | The owner's wallet is locked; nothing was sent                                         |
| `429` `FREE_BUYER_BUSY`              | The buyer is busy with other requests; retry after the `retry-after` delay             |
| `504` with `gyblos_never_sent: true` | The request waited too long for a slot and was never sent; it can be retried           |

## The owner's duties

- **Your wallet pays for everything.** A key limits what one person can spend in
  total; your buyer's price ceilings and payment session limits still apply to
  every request.
- **Watch usage.** **Connections** shows each key's limit and use.
- **Revoke at once on suspicion**, and remove that person's network access.
- **A limit caps the total, not the rate.** A leaked key can be spent up to its
  limit quickly. Keep limits low and create new keys as needed.
- **Capacity is shared.** The buyer admits at most four active or queued chat
  requests in total, including your own tools and Desktop Chat. One busy
  recipient can make everyone else wait.
- **One uncertain payment pauses everyone.** If a paid request ends in an
  uncertain state, the key ledger needs review: every key, your own inference
  and new key creation pause until it is reconciled. Recipients see
  `BUYER_KEY_NEEDS_REVIEW`. Resolve it in the desktop app with **Connect agents
  → Review payments**
  ([buyer API keys](buyer-api-keys.md#persistence-and-interruption),
  [recovery](recovery.md)). Never delete the permission ledger or its lock.

## Why public exposure is not supported

Pointing ngrok, a Cloudflare quick tunnel, Tailscale Funnel or a public reverse
proxy at the bare buyer does not work, and making it work is unsafe:

- The tunnel sends its public host name as `Host`, so the buyer answers `421`.
  Making it work needs a `Host` rewrite (for example ngrok's host-header
  rewrite), which bypasses the buyer's DNS-rebinding defense on the whole port.
- Behind that rewrite, the internet reaches every route on the port: the owner's
  control routes, protected only by the operator token, and the inference
  routes, with no rate limits, no per-key concurrency limits and no limits per
  address.
- In front of a buyer started with `gyblos buyer free`, every internet caller
  becomes the owner, with no key and no limit.

The buyer gateway is the supported way to share a buyer publicly. It is a
separate edge that forwards only inference routes, accepts only delegated keys
and adds rate and concurrency limits. Until it ships, share only over a private
network with the recipes above.
