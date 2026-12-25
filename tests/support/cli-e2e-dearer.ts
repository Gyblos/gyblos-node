import { PAID_BUYER } from '@gyblos/buyer/constants';
import { ROUTES } from '@gyblos/config';
import { BUYER_API } from '@gyblos/protocol/buyer-api';

import { CHAT_ROOMY_CEILINGS } from './cli-e2e-chat';
import { CLI_E2E } from './cli-e2e-constants';
import { sellerChoice } from './cli-e2e-cut-answer';
import { CLI_E2E_MODEL, CLI_E2E_PRICES, type cliE2eHost } from './cli-e2e-host';
import { cliE2eAnySeller } from './cli-e2e-listed';
import type { CliE2ePrice } from './cli-e2e-setup';

export const DEARER_MARKETS = ['its own sellers', 'any seller'] as const;
export type DearerMarket = (typeof DEARER_MARKETS)[number];
export const DEARER_DEPOSIT = 1_000_000n;
const MAX_TOKENS = 16;

type Host = Awaited<ReturnType<typeof cliE2eHost>>;
type Buyer = Awaited<ReturnType<Host['buyer']>>;
type Seller = Awaited<ReturnType<Host['seller']>>;

export function dearerPerson(
  host: Host,
  sellers: Seller[],
  market: DearerMarket,
  usdcAtomic = DEARER_DEPOSIT,
) {
  return host.buyer(
    sellers,
    (config) => {
      Object.assign(config.request, { priceCeilings: CHAT_ROOMY_CEILINGS });
      if (market === 'any seller') cliE2eAnySeller(host)(config);
    },
    { usdcAtomic, desktopChosenPrices: true },
  );
}
export async function dearerAsker(
  buyer: Buyer,
  content = 'synthetic question',
) {
  const headers = {
    authorization: `${PAID_BUYER.authScheme} ${await buyer.token()}`,
    'content-type': 'application/json',
  };
  const ask = async (path: string, extra: object, more: object = {}) => {
    const response = await fetch(buyer.url + path, {
      method: 'POST',
      signal: AbortSignal.timeout(CLI_E2E.caseMs),
      headers: { ...headers, ...more },
      body: JSON.stringify({
        ...extra,
        model: CLI_E2E_MODEL,
        messages: [{ role: 'user', content }],
        max_tokens: MAX_TOKENS,
      }),
    });
    const { error }: { error?: { code?: string } } = await response.json();
    return [response.status, error?.code];
  };
  return {
    ask: () => ask(ROUTES.inference, {}),
    async choose(seller: Seller, price: CliE2ePrice = CLI_E2E_PRICES.HIGH) {
      const status = await fetch(buyer.url + BUYER_API.STATUS_PATH, {
        headers,
      });
      const { policyId }: { policyId: string } = await status.json();
      return ask(
        BUYER_API.CHANNEL_CHAT_PATH,
        {
          [BUYER_API.SELLER_CHOICE_FIELD]: sellerChoice(seller, price),
        },
        { 'if-match': `"${policyId}"` },
      );
    },
  };
}
