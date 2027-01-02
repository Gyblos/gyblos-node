# Gyblos Gateway

Serve Chat Completions, stateless Responses and Messages through one gateway
with your selected Gyblos sellers and provider keys. Start with GitHub web
sign-in and bring your own key (BYOK) on a Worker without running a buyer. The
console includes revocable API keys, a streaming Playground and per-model and
per-key metrics. An optional
[managed setup](../../docs/gateway.md#managed-inference) lets accounts buy
inference credits and share an operator-funded buyer.

For a free service, choose
[private shared buyers](../../docs/gateway.md#private-shared-buyers) or
[open GitHub registration](../../docs/gateway.md#open-registration). Both use
wallet-free buyers. Each user can try an available model in the Playground or
issue a key without installing a client. Authorized operators can offer
[optional welcome credit](../../docs/gateway.md#shared-welcome-credit) with one
balance per eligible GitHub account across its API keys. Run the
[local software checks](../../docs/gateway-code-acceptance.md) on your build.
Use the [release checklist](../../docs/gateway-free-acceptance.md) to verify the
installation before launch.

[Installation and operations](../../docs/gateway.md) ·
[Free buyers](../../docs/adr/0098-hosted-gateway.md) ·
[Managed architecture](../../docs/adr/0099-managed-gateway-credit-and-shared-channels.md)
· [Seller routes](../../docs/transports.md) ·
[Merchant connector](../../docs/managed-merchant.md) ·
[Client guide](../docs/content/docs/buyers/gateway.mdx) ·
[Guía en español](../docs/content/docs/buyers/gateway.es.mdx) ·
[Apache 2.0](../../LICENSE)

| Directory      | Responsibility                                                                             |
| -------------- | ------------------------------------------------------------------------------------------ |
| `src/edge`     | Cloudflare Worker, Better Auth, D1 usage and balances, provider requests and buyer bridges |
| `src/host`     | Outbound connectors for dedicated free buyers or shared operator buyers                    |
| `src/merchant` | Private buyer and seller sessions, durable per-line receipts and concurrent HTTP inference |
| `src/web`      | Browser console, built as Worker static assets                                             |
| `scripts`      | First-time configuration, client build and connector image build                           |
| `migrations`   | Generated D1 schema history                                                                |

[DESIGN.md](DESIGN.md) holds the visual and interaction rules of the console.

## Try the contracts locally

From the repository root with the pinned Node and pnpm versions, run the
following commands. They require no provider credentials or remote deployment.

```sh
pnpm install --frozen-lockfile
pnpm gateway:build
node --import tsx --test tests/gateway*.test.ts
```

The native test uses a local Iroh seller and a synthetic engine. Check whether
your platform skipped it. A successful UI build alone does not exercise a buyer.

## Extend the dashboard

The console uses [shadcn/ui](https://ui.shadcn.com/) with Base UI, the Nova
style, Tailwind CSS v4 and [Hugeicons](https://hugeicons.com/). Run the pinned
CLI from this directory to inspect the configuration and preview changes.

```sh
pnpm exec shadcn info --json
pnpm exec shadcn add @shadcn/combobox --dry-run
```

Compose pages from `src/web/components/ui`. Use links for navigation and buttons
for actions. Give icon actions an accessible name. Keep the Worker’s content
security policy intact by putting styles in `src/web/styles.css` or its imports.
The build scans only this console. Fonts, icons and styles ship with the Worker.
Test the sidebar, selectors, dialogs and keyboard focus at both mobile and
desktop widths.

## Deploy your own instance

Use a Cloudflare account with D1, Durable Objects, Workers and custom domains.
Choose [how accounts sign in](../../docs/gateway.md#choose-how-people-sign-in).
Web invitations use a GitHub OAuth App with separate Worker secrets. They
support BYOK, shared free offers or configured managed models. Device
invitations use a dedicated buyer on a Linux Docker host with persistent storage
and the Gyblos GitHub buyer issuer. They also support free models and eligible
welcome credit. Both invitation types can share a single deployment.

Copy [the example](gateway.example.json) to `gateway.private.json` inside this
directory and supply your new database ID, hosts and any invited GitHub IDs. For
private sharing, include a web invitation and set `sharedAccess: "invited"` with
`sharedBuyers`. Omitting `sharedAccess` with a pool enables open signup, even if
you set `accounts`. Pin actual free sellers or use `sellers: []` with
[explicit promotions](../../docs/gateway.md#shared-welcome-credit) on every slot
and a separately authorized issuer. A credit-backed model consumes the user's
grant even when registration is free. Set `managedOnly: true` on each web
invitation. From the repository root, `pnpm gateway:init` generates private
settings locally. It generates a Docker Compose file for device invitations and
shared free buyers. It never deploys. Follow the
[operator guide](../../docs/gateway.md) to configure sign-in, apply the schema
and start the services. Back up the settings securely before deployment.

Connected OpenAI, OpenRouter and Anthropic keys can incur provider charges. The
operator can read requests in transit and decrypt provider keys.

Credits are off by default. Enabling them requires a separate, reviewed setup. A
`managed/` route uses prepaid USD credits and an operator’s reusable payment
channel. The account that funded a top-up never supplies a wallet key to the
gateway. There is no automatic switch between payment methods.
