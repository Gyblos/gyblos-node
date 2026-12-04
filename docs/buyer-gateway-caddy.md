# Direct HTTPS for the buyer gateway with Caddy

Use this configuration for a dedicated Linux VPS on which Caddy, the
authenticated buyer and the gateway run together. Recipients connect to Caddy
over HTTPS. Caddy forwards requests to the gateway on loopback port 4034. The
gateway accepts delegated-key routes and sends them to the authenticated buyer
on loopback port 4031. Never point the public front at the buyer port. Direct
TLS termination keeps a separate tunnel provider out of this path.
[Named tunnel runbook](buyer-tunnel.md).

## Prepare the host

1. Point the public hostname's A record at the VPS. If you publish an AAAA
   record, verify IPv6 reaches the same Caddy instance. Use DNS-only records for
   direct TLS. Allow public TCP 80 and 443 for HTTPS redirects, certificate
   validation and service. Restrict administrative access to your management
   network or VPN. Keep buyer, gateway and Caddy administration ports
   inaccessible from public IPv4 and IPv6.
2. Run the authenticated buyer and the gateway under separate unprivileged
   accounts, each with its own private Gyblos home (0700). Keep each service's
   environment in a separate owner-only file (0600). Run Caddy under its
   packaged service account. Neither the gateway nor Caddy needs permission to
   read the buyer's wallet or keys. Store no delegated key or connector token in
   the Caddyfile. Keep request/access logging, debug logging and header capture
   off. The reference suppresses HTTP request-error and proxy logs on this
   dedicated instance because errors can include request context.
3. Start the authenticated buyer using the
   [buyer instructions](running-a-node.md). Fund it if you intend to route paid
   requests. The unauthenticated free-mode buyer cannot be used here. Under the
   gateway account, set `GYBLOS_HOME` to that account's own private home and run
   `gyblos buyer gateway start`. Run gateway status and service commands under
   that same gateway account and home. The default address mode is `forwarded`.
   If using a desktop buyer on this host, select its upstream port with
   `--upstream-port 4033`. Check `gyblos buyer gateway status --json` and the
   local gateway's `/healthz` before enabling Caddy.
4. For persistent service, use the
   [gateway service instructions](running-a-node.md). Stop the foreground
   gateway before installing the service. Start the authenticated buyer
   independently. Review `gyblos buyer gateway service install --dry-run` before
   installation. The Linux systemd user unit limits writes within the Gyblos
   home to the gateway directory. Enable lingering for that account if it must
   run before login. Keep the port and address mode in the private
   `buyer-gateway.env`. Configure Caddy and DNS before supplying a public origin
   for the service's installation check.
5. Keep Caddy, the OS and Gyblos updated. Before planned maintenance, stop
   admitting new traffic and wait for in-flight requests to drain. Recheck the
   public keyless challenge and a synthetic streaming response after upgrades.
   If administrative login noise warrants it, use rate limiting or fail2ban on
   administrative logs. Collecting inference headers to drive IP bans would
   expose credentials.

## Caddyfile

Replace `gateway.example.com` with the DNS hostname. Use the global options on a
dedicated Caddy instance; integrating them into a shared instance changes
logging and header timeouts for its other sites.

For the packaged Linux Caddy service, add this service drop-in with
`systemctl edit caddy`. Systemd creates a directory owned by the Caddy service
account at each start and restricts access to that account. The Unix socket
keeps configuration changes out of reach of the other local service accounts.

```ini
[Service]
RuntimeDirectory=caddy-admin
RuntimeDirectoryMode=0700
```

Apply the unit change with `systemctl daemon-reload`. Restart Caddy after
installing the Caddyfile and before sharing any keys. For subsequent changes,
run
`caddy reload --config /etc/caddy/Caddyfile --adapter caddyfile --address unix//run/caddy-admin/admin.sock`
as the Caddy service account.

```text
{
	admin unix//run/caddy-admin/admin.sock
	log default {
		exclude http.log http.handlers.reverse_proxy
	}
	servers {
		timeouts {
			read_header 10s
		}
	}
}

gateway.example.com {
	header Strict-Transport-Security "max-age=31536000"
	request_header -CF-Connecting-IP
	request_header -X-Forwarded-For
	request_header -Forwarded

	reverse_proxy 127.0.0.1:4034 {
		flush_interval -1
		lb_try_duration 5s
		lb_try_interval 250ms
		lb_retry_match method GET
		transport http {
			dial_timeout 1s
			keepalive off
		}
	}
}
```

Validate with `caddy validate --config /etc/caddy/Caddyfile --adapter caddyfile`
before reloading the Caddy service. The public hostname enables automatic HTTPS,
including issuance and renewal through a public CA such as Let's Encrypt. HSTS
tells browsers to require HTTPS on subsequent visits. Keep Caddy's certificate
storage persistent and private to the Caddy account.
[Automatic HTTPS](https://caddyserver.com/docs/automatic-https).

**Client addresses.** The reference strips incoming `X-Forwarded-For`,
`CF-Connecting-IP` and `Forwarded` and uses Caddy's default forwarding behavior
to supply the immediate client's address. It assumes the client reaches Caddy
directly. A CDN or second proxy changes the TLS and address trust boundary. Keep
`GYBLOS_GATEWAY_ADDRESS_MODE=forwarded` in managed service configuration.

**Streaming and retries.** `flush_interval -1` flushes each response write
immediately. Keep response buffering off. A client disconnect can leave a
dispatched inference running and chargeable. The ten-second header timeout
bounds slow incoming headers. The upstream transport intentionally has no short
`read_timeout` or response-header timeout; first tokens and gaps in legitimate
streams can take minutes. The one-second dial timeout applies only to
establishing a loopback connection. During a restart Caddy can retry a refused
connection for five seconds because the gateway could not have received the
request. After a connection succeeds, only GET matches the retry policy. Keep
non-idempotent inference POSTs out of that matcher. Upstream keep-alive is
disabled to avoid reuse and transport-level replay of a request on a stale
connection.
[Reverse proxy options](https://caddyserver.com/docs/caddyfile/directives/reverse_proxy).

## Verify and recover

- From outside the host, request `https://gateway.example.com/v1/models`
  **without a key**. Require HTTP 401 with the JSON `error.code` value
  `GATEWAY_UNAUTHORIZED`. If either differs, suspend the public route and verify
  that Caddy targets the gateway port. Local status cannot verify an
  independently configured proxy, certificate or DNS route.
- Verify streaming without a paid request using a staging setup with an unfunded
  synthetic buyer that accepts a synthetic delegated key. Have it emit an SSE
  event, wait for confirmation from the client, then emit the final event. Send
  a streaming POST through Caddy to the gateway and use an unbuffered client.
  The first event must arrive while the final event is withheld. The reference
  was checked on loopback with Caddy 2.11.9, a temporary test certificate and
  the real gateway in front of a synthetic buyer. The check also verified HSTS,
  sanitized forwarding headers, recovery from a refused dial and a single
  upstream dispatch after a POST reset. Public ACME issuance and VPS deployment
  require separate operator verification.
- A certificate error calls for checking DNS, firewall rules, system time and
  Caddy's certificate storage. A 502 points first to gateway availability and
  the configured loopback port. A 401 with a key calls for checking the
  recipient's key locally. A 429 calls for checking gateway limits. If a paid
  POST loses its response after dispatch, reconcile any uncertain payment on the
  buyer before making another call.
- Have recipients disable automatic retries for HTTP and streams. Send the HTTPS
  base URL ending in `/v1` and the recipient's limited key through a private
  channel, together with this notice. To remove access, revoke the key at the
  buyer.

> This endpoint is run by the person who gave you this key. Your prompts and
> responses pass through their computer and can technically be read by them and
> by the seller that answers. If the endpoint uses a tunnel provider, the
> provider can technically see them too, and your key.

Sharing: requests through this gateway pass through this computer. You can
technically read their prompts and responses. Tell the people you give a key to.

Gyblos records and displays structural counts, spending per key and status
flags. It never records recipients' prompts or responses at the gateway. The
seller that answers the request can read it. Direct HTTPS terminates on the
operator's Caddy server. When using the alternative tunnel path, the following
disclosure also applies.

Sharing: the tunnel provider ends the encrypted connection before this computer,
so it can technically see this traffic, including the API keys clients send.
