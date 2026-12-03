# Tunnel providers for the buyer gateway

**Status: evaluation with a recommended decision; founder input is required
(issue #855).** Nothing here changes behavior. It answers the evaluation
questions in #855 (whether Gyblos may ship or fetch the ngrok agent, how ngrok
compares with `cloudflared`, and whether ngrok is worth a second provider) and
records two findings that change #854 (Cloudflare tunnel support) and #858
(desktop remote access). Implementation waits for the edge gateway (#843). It
builds on the [buyer gateway](buyer-gateway.md) design, which puts the public
front (Caddy or a tunnel) in front of a loopback-only edge and fixes the
disclosure texts.

Provider terms, prices and limits were read from each provider's own pages on
2026-12-02 and change without notice. Re-check them before implementing. This is
an engineering reading of the terms, not legal advice.

## Summary

- **Cloudflare quick tunnels cannot stream.** Cloudflare documents that quick
  tunnels do not support Server-Sent Events. Streamed answers, the default for
  coding tools, cannot pass through the only Cloudflare path that needs no
  account. Every Cloudflare path that streams needs a Cloudflare account and a
  domain on Cloudflare.
- **No zero-account path is fit to build on.** The services that give a public
  HTTPS URL without an account (Pinggy, localhost.run, Serveo) document no
  streaming support, read the traffic, and limit or can end the service at will.
  Every option that is verified, or likely, to stream needs at least one
  account: Cloudflare with a domain, ngrok, Tailscale, or a server the operator
  rents. The one-switch desktop flow proposed in #858 therefore needs a setup
  step, unless Gyblos runs its own relay.
- **ngrok's terms forbid bundling or fetching its agent for Gyblos operators
  without ngrok's written consent.** Each operator would hold their own ngrok
  account, and distributing the agent to such customers is "subject to ngrok's
  prior written consent". An agent the operator installs themselves needs
  nothing from ngrok.
- **Recommendation:** ship the Cloudflare named tunnel (#854) and the Caddy
  reference (#857) first. Reposition quick tunnels as non-streaming trials. Do
  not implement ngrok in the first release; if it is adopted later, only as a
  bring-your-own-agent provider (section 5). Evaluate Tailscale Funnel as the
  privacy-preferred tunnel once its streaming behavior is measured.

## 1. Streaming and the quick-tunnel finding

The gateway carries OpenAI- and Anthropic-compatible requests. Coding tools
stream by default, so most answers are `text/event-stream` responses that run
for seconds to minutes ([response policy](buyer-gateway.md#4-response-policy)).
A front that cannot pass Server-Sent Events breaks the main use.

Cloudflare's quick tunnel documentation states:

- "Quick Tunnels do not support Server-Sent Events (SSE)."
- "Each Quick Tunnel supports up to 200 in-flight requests. Additional requests
  return a `429` response."
- "Quick Tunnels are for testing and development. For production, create a
  Cloudflare Tunnel." "Quick Tunnels have no uptime guarantee."

Consequences:

- **The no-account Cloudflare path cannot carry streaming inference at all.** A
  quick tunnel can carry only non-streamed requests, and the client must turn
  streaming off. Non-streamed answers also wait for the whole generation, so the
  125-second proxy read timeout (below) applies to the entire answer.
- **Named tunnels are the only Cloudflare option that streams.** The limitation
  is documented for quick tunnels only. A named tunnel needs a Cloudflare
  account, "A domain on Cloudflare (required to publish applications)", a tunnel
  created in the dashboard and its token. Streaming through a named tunnel
  should still be measured once (#854 acceptance).
- **All Cloudflare-proxied traffic has a 125-second proxy read timeout** (Error
  524 when nothing reaches Cloudflare for that long). A streamed answer that
  sends its first byte late can hit it. The gateway should send the response
  headers, or an early SSE comment, before the first token. This applies to
  named tunnels too.
- **#854:** quick tunnel mode must be presented as a non-streaming trial or
  dropped. If it stays, the gateway in quick tunnel mode should reject
  `stream: true` with a coded, explained error rather than letting the client
  hang. The gateway design's threat model (T8) already calls quick tunnels
  trials; this adds that they cannot stream.

## 2. Decision matrix: ways to give a buyer a public HTTPS address

| Option                                                      | Operator needs                                                                                              | Streams (SSE)                                               | Who can read plaintext                                                                          | Cost                                                      | Distribution and terms                                                                                                                                             | Fits                                                                  |
| ----------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------- | ----------------------------------------------------------------------------------------------- | --------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------ | --------------------------------------------------------------------- |
| A. Cloudflare quick tunnel                                  | Nothing                                                                                                     | **No** (documented)                                         | Cloudflare (terminates TLS)                                                                     | Free                                                      | `cloudflared` is Apache-2.0, checksums published; "testing and development" only                                                                                   | Non-streaming trials                                                  |
| B. Cloudflare named tunnel (#854)                           | Cloudflare account, a domain on Cloudflare, a tunnel and its token                                          | Yes (only quick tunnels are documented without it); measure | Cloudflare (terminates TLS)                                                                     | Free on all plans (the domain costs)                      | As A                                                                                                                                                               | Persistent sharing, operators with a domain                           |
| C. ngrok                                                    | ngrok account and authtoken; installs ngrok themselves (section 5)                                          | Not documented as limited; measure                          | ngrok (terminates TLS); end-to-end TLS is "contact sales"                                       | Free tier: 1 GB and 20,000 requests a month; paid from $8 | Proprietary agent; Gyblos may not bundle or fetch it (section 4)                                                                                                   | Operators without a domain, if they install ngrok                     |
| D. Tailscale Funnel                                         | Tailscale account and client, MagicDNS and HTTPS certificates enabled, Funnel allowed in the tailnet policy | Not documented; measure                                     | **Nobody but the operator**: TLS terminates on the device; the relay "cannot decrypt"           | Free Personal plan "for non-commercial use"; paid plans   | Client is BSD-3-Clause; service in beta; non-configurable bandwidth limits; Personal plan non-commercial                                                           | Privacy-preferred tunnel, no domain needed                            |
| E. Reverse proxy on a rented server (#857)                  | A server with a public address, a domain, Caddy                                                             | Yes, with `flush_interval -1` (#857)                        | Nobody but the operator                                                                         | Server and domain                                         | No third-party agent                                                                                                                                               | Production; the gateway design's privacy-preferred option             |
| F. Zero-account SSH tunnels (Pinggy, localhost.run, Serveo) | Nothing (plain `ssh -R`)                                                                                    | Not documented                                              | The provider (Pinggy states it reads tunnel traffic)                                            | Free tiers                                                | Small providers; Pinggy's free tunnels end after 60 minutes; service may be suspended without notice; free tiers may put the operator's IP in hostnames or headers | Not recommended                                                       |
| G. Account-based alternatives (zrok, Microsoft dev tunnels) | An account                                                                                                  | Not documented                                              | zrok claims end-to-end encryption (not verified for public frontends); Microsoft terminates TLS | Free tiers                                                | zrok is Apache-2.0; dev tunnels expire when unused                                                                                                                 | No advantage over B to D                                              |
| H. A relay run by Gyblos                                    | Nothing                                                                                                     | Yes, if built to                                            | Nobody but the operator, if it passes TLS through by SNI as Funnel does                         | Gyblos pays for traffic                                   | Gyblos becomes an infrastructure operator: abuse handling, availability, cost and legal exposure                                                                   | Only path to a true one-switch flow; a founder-level product decision |

`bore` (MIT, raw TCP, no TLS by default) gives no HTTPS address and is left out.
"Measure" means the documentation is silent and one live streaming test is
needed before that option is offered.

## 3. Consequences for the one-switch desktop flow (#858)

The #858 mockup proposes a switch that, once confirmed, produces a public URL.
Against the matrix:

- **Only option A, a Cloudflare quick tunnel, works with no setup, and it cannot
  stream.** A switch backed by A would have to say plainly that it is a
  non-streaming trial, with the 200-request cap, no uptime guarantee and a URL
  that changes every start.
- **Every streaming option needs one setup step before the first switch:**
  pasting a Cloudflare tunnel token and hostname (B), pasting an ngrok authtoken
  after installing ngrok (C), or signing in to Tailscale and allowing Funnel
  (D). After that one-time step the switch can work as proposed.
- **Only option H gives a true one-switch flow with streaming.** It is a
  strategic decision, not a UI detail, because Gyblos would carry other people's
  traffic.

The mockup's states map onto this: its "unavailable" state becomes "provider not
set up", with the setup step as its action. Whatever is chosen, the disclosure
text must name the provider that can read traffic. Option D (and E) would allow
the shorter disclosure, without the provider sentence, because no third party
sees plaintext.

## 4. ngrok licensing and redistribution

### The terms

From the ngrok Terms of Service, section "Use of Services", paragraph "License
to ngrok Services" (<https://ngrok.com/tos>, last updated 2026-03-02):

- ngrok grants "a non-exclusive, non-transferable, non-sublicensable, revocable
  right" to use the services and to download and copy the ngrok Agent, the
  client software.
- If you have an ngrok account, you may distribute the agent to third parties
  who use an application you created, provided "you, not your customer, maintain
  an account with ngrok". These third parties are "Customer Licensees", and you
  are responsible for their use.
- Distribution to customers who maintain their own ngrok accounts is allowed
  only "subject to ngrok's prior written consent (which it may grant or withhold
  in its discretion)".

Other clauses that matter here:

- Acceptable use forbids making the services available to third parties "or
  offer it on a standalone basis", and uses that compete with ngrok's business.
  Modifying or reverse engineering the agent is not granted.
- The account holder is "solely responsible" for all use under the account,
  including by Customer Licensees "whether or not authorized", and indemnifies
  ngrok for content sent over the tunnels.
- On the free tier, ngrok may put the agent's IP address in hostnames or HTTP
  headers, which can reveal the operator's own address to the people they share
  with.
- The source is closed. The download page publishes no checksums; releases are
  signed by ngrok, Inc.

### What it means for Gyblos

Gyblos holds no operator's accounts, so every Gyblos operator would be a
customer with their own ngrok account: the consent case.

| Mechanism                                                              | Verdict                                                                                                                                                                                                                                                  |
| ---------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Bundle the agent with the desktop app or the `gyblos` npm package      | **Not allowed** without ngrok's written consent                                                                                                                                                                                                          |
| Download-on-demand by Gyblos from ngrok's servers (the #855 candidate) | **Not cleared.** Gyblos software would fetch and install the agent for operators with their own accounts; whether that is distribution is a legal question the terms do not answer. Without published checksums, #854's pinned-hash design cannot apply. |
| One ngrok account held by Gyblos for everyone                          | **Rejected.** Gyblos would answer for every operator's traffic and pay for it, against the non-custodial posture                                                                                                                                         |
| The operator installs ngrok; Gyblos runs it with the operator's token  | **Allowed.** Gyblos distributes nothing; the operator accepted ngrok's terms with their account                                                                                                                                                          |
| Embed ngrok's SDK (`@ngrok/ngrok`, MIT or Apache-2.0)                  | **Possible, not recommended now.** The SDK code is permissively licensed and the service stays under the terms, but it is a native add-on that runs the tunnel inside the gateway process instead of as a supervised child like #854                     |

To bundle or download the agent, Gyblos would need ngrok's written consent for
distribution to customers with their own accounts, and a legal review of the
responsibility and indemnity clauses.

## 5. The bring-your-own ngrok agent, if adopted later

This is the only ngrok shape the terms allow without consent. It keeps #854's
lifecycle (state file, supervision through runtime helpers, status and stop,
canary tests) and changes only acquisition and the token.

**Operator steps (CLI):**

1. Install ngrok from ngrok's site or a package manager, and create an ngrok
   account. Gyblos links to ngrok's download page and does nothing else.
2. Copy the authtoken from the ngrok dashboard.
3. Run the gateway, then
   `NGROK_AUTHTOKEN=… gyblos buyer tunnel start --provider ngrok`, optionally
   with `--public-url https://<domain>` for a domain the account owns.
4. `gyblos buyer tunnel status` prints the public URL to the operator only;
   `stop` ends the agent.

**What Gyblos does:**

- **Finds the binary, never fetches it.** Resolution order: an explicit
  environment override naming the binary, then `PATH`, then well-known install
  locations per platform (Homebrew prefixes on macOS, `/usr/local/bin` on Linux,
  the installer's location on Windows). When none is found, a coded error with a
  static hint pointing to ngrok's download page. No download, no bundling, no
  `ngrok update`.
- **Passes the token only in the child's environment.** `NGROK_AUTHTOKEN`
  overrides the agent's config file. Gyblos never puts the token in argv, state
  files or logs, and never reads or writes the operator's own `ngrok.yml`; when
  the variable is unset, the agent falls back to the operator's own
  configuration.
- **Starts** `ngrok http 127.0.0.1:<gatewayPort>`, adding
  `--url https://<domain>` when a public URL was given (`--domain` is
  deprecated). Logging is set through a Gyblos-owned config file passed with
  `--config`, containing only `agent.log: stdout` and `agent.log_format: json`.
  The current CLI reference documents these as config keys, not as `--log`
  flags. Whether a second `--config` merges with the operator's own file must be
  verified.
- **Discovers the URL** from the first `https://` URL in the agent's JSON log
  lines, within a bounded timeout. Other log lines are parsed for state only and
  discarded, never logged raw, as #854 requires.
- **Identifies clients** by the default `forwarded` mode, which assumes the
  agent appends `X-Forwarded-For` (to verify).
- **Discloses the provider:** "ngrok also carries this traffic and can
  technically see it", and on the free tier, that ngrok may show the computer's
  IP address to the people the operator shares with.

**Desktop (desktop milestone):** the Remote access section would gain a provider
choice. For ngrok: an "ngrok not found" state with a link to ngrok's download
page (the mockup's unavailable state), a field for the authtoken kept in the
operating system's credential store and passed to the child's environment, and
the same switch afterwards. No in-app download.

**Before offering it:** measure SSE streaming, a long streamed answer and the
client-address header with a real ngrok account, on macOS, Linux and Windows.

## 6. ngrok compared with `cloudflared`

| Aspect            | Cloudflare quick tunnel                          | Cloudflare named tunnel                                                               | ngrok free                                                                                                            | ngrok paid                                                                                     |
| ----------------- | ------------------------------------------------ | ------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------- |
| Account and setup | None                                             | Account, a domain on Cloudflare, a tunnel created in the dashboard                    | Account and authtoken                                                                                                 | Same; bring-your-own domains from Pay-as-you-go                                                |
| Public URL        | Random `*.trycloudflare.com`, new every start    | The operator's hostname                                                               | One fixed `*.ngrok-free.app` dev domain per account                                                                   | ngrok domains or the operator's own                                                            |
| Streaming (SSE)   | **Not supported**                                | Supported; measure                                                                    | Not documented as limited; measure                                                                                    | Same                                                                                           |
| TLS termination   | Cloudflare edge                                  | Cloudflare edge                                                                       | ngrok edge                                                                                                            | ngrok edge by default; end-to-end TLS with agent termination, "contact sales" on Pay-as-you-go |
| Token handling    | None                                             | `TUNNEL_TOKEN` environment variable or `--token-file`; Cloudflare's examples use argv | `NGROK_AUTHTOKEN` environment variable, which takes precedence over the config file                                   | Same                                                                                           |
| Limits            | 200 in-flight requests, then `429`; testing only | 125 s proxy read timeout without data; four connections per tunnel, up to 25 replicas | 1 GB out and 20,000 HTTP requests a month; 4,000 requests a minute; 3 endpoints; interstitial for browser `GET`s only | Hobbyist: 5 GB and 100,000 requests included; Pay-as-you-go: metered                           |
| Price             | Free                                             | Free on all plans                                                                     | Free                                                                                                                  | Hobbyist $10 a month ($8 billed yearly); Pay-as-you-go $20 a month base                        |
| Binary            | Apache-2.0, SHA-256 checksums on releases        | Same                                                                                  | Proprietary, signed, no published checksums                                                                           | Same                                                                                           |

Notes:

- 20,000 requests a month is about 650 a day. One coding agent can use that in a
  working day, so ngrok's free tier suits a trial, not continuous sharing.
- Coding tools are not browsers, so ngrok's free-tier warning page does not
  affect them. A browser client would send `ngrok-skip-browser-warning`.
- Only ngrok's paid end-to-end TLS keeps the provider out of the plaintext. It
  needs the operator's own domain and certificate, which removes ngrok's setup
  advantage over a named tunnel.

## 7. Recommendation

1. **#854:** ship the Cloudflare named tunnel as the persistent path. Keep quick
   tunnels only as a labeled non-streaming trial that rejects `stream: true`
   with an explained error, or drop them. Send response headers or an early SSE
   comment so slow first tokens do not hit the 125-second timeout. Measure
   streaming through a named tunnel as part of acceptance.
2. **#855:** do not implement ngrok in the first release. If operators without a
   domain ask for it, implement section 5 only. Do not ask ngrok for
   distribution consent unless the founder wants a bundled experience.
3. **#857:** remains the privacy-preferred production path.
4. **Tailscale Funnel:** open an evaluation issue to measure streaming and to
   settle the Personal plan's non-commercial limit. It is the only tunnel in
   which the provider cannot read prompts, and it needs no domain.
5. **#858:** design the desktop flow with a one-time provider setup step before
   the switch, or label a quick-tunnel switch as a non-streaming trial. A relay
   run by Gyblos (option H) is the only route to a true one-switch flow and
   needs a separate founder decision.

## Founder input required

- Accept or reject: no ngrok provider in the first release, and the
  bring-your-own-agent shape if it comes later.
- What quick tunnels are for, now that they cannot stream (#854).
- The desktop flow (#858): a one-time provider setup step, a non-streaming trial
  switch, or a Gyblos-run relay (option H).
- Whether to evaluate Tailscale Funnel as the privacy-preferred tunnel.

## Sources

- ngrok Terms of Service: <https://ngrok.com/tos>
- ngrok pricing and free plan limits: <https://ngrok.com/pricing>,
  <https://ngrok.com/docs/pricing-limits/free-plan-limits>
- ngrok TLS termination:
  <https://ngrok.com/docs/universal-gateway/tls-termination/>
- ngrok agent CLI and configuration: <https://ngrok.com/docs/agent/cli/>,
  <https://ngrok.com/docs/agent/config/>,
  <https://ngrok.com/docs/agent/config/v3/>
- ngrok SDKs: <https://github.com/ngrok/ngrok-go>,
  <https://github.com/ngrok/ngrok-javascript>,
  <https://github.com/ngrok/ngrok-rust>
- Cloudflare quick tunnels:
  <https://developers.cloudflare.com/tunnel/get-started/quick-tunnels/>
- Cloudflare Tunnel: <https://developers.cloudflare.com/tunnel/>,
  <https://developers.cloudflare.com/tunnel/get-started/>,
  <https://developers.cloudflare.com/tunnel/configuration/>
- `cloudflared` run parameters:
  <https://developers.cloudflare.com/cloudflare-one/networks/connectors/cloudflare-tunnel/configure-tunnels/cloudflared-parameters/run-parameters/>
- Cloudflare connection limits:
  <https://developers.cloudflare.com/fundamentals/reference/connection-limits/>
- `cloudflared`: <https://github.com/cloudflare/cloudflared>
- Tailscale Funnel and pricing: <https://tailscale.com/kb/1223/funnel>,
  <https://tailscale.com/pricing>, <https://tailscale.com/terms>,
  <https://github.com/tailscale/tailscale>
- Pinggy: <https://pinggy.io/docs/>, <https://pinggy.io/terms_of_service/>
- localhost.run: <https://localhost.run/docs/>
- Serveo: <https://serveo.net/docs/>, <https://serveo.net/terms/>
- bore: <https://github.com/ekzhang/bore>
- zrok: <https://github.com/openziti/zrok>
- Microsoft dev tunnels:
  <https://learn.microsoft.com/azure/developer/dev-tunnels/>
