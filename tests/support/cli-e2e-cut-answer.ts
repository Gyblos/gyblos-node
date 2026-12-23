import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import type { ServerResponse } from 'node:http';
import { setTimeout as delay } from 'node:timers/promises';

import { PROTOCOL_FEE } from '@gyblos/config';
import { batchPoolPathsIn } from '@gyblos/config/home-payments';
import { usdcToAtomic } from '@gyblos/node/node-config-price';
import { openBatchBuyerPool } from '@gyblos/payments-upto/batch-session';
import type { BuyerSellerChoice } from '@gyblos/protocol/buyer-api';
import { grossAtomicPerMtok } from '@gyblos/protocol/payment-binding';
import {
  PAYMENT_SESSION,
  SESSION_CODES,
  sessionFail,
} from '@gyblos/protocol/payment-session';

import {
  CLI_E2E_CONTEXT_TOKENS,
  CLI_E2E_MODEL,
  CLI_E2E_OFFERS,
  CLI_E2E_PRICES,
  type CliE2eHost,
  type CliE2ePrice,
} from './cli-e2e-host';
import { CONTRACT_TEXT } from './engine-contract';
import { chunk, contractCompletion, HEADERS } from './fake-openai';

export const CUT_MOMENTS = {
  HALF: 'half',
  LAST_WORD: 'last-word',
} as const;
export type CutMoment = (typeof CUT_MOMENTS)[keyof typeof CUT_MOMENTS];

const HALF_ANSWER = CONTRACT_TEXT[0];
const LAST_WORD = CONTRACT_TEXT[1];
const STALE_CONNECTION_MS = 90_000;
const RETRY_MS = 1_000;

type Seller = Awaited<ReturnType<CliE2eHost['seller']>>;
type Buyer = Awaited<ReturnType<CliE2eHost['buyer']>>;

export async function cuttingSeller(
  host: CliE2eHost,
  price: CliE2ePrice = CLI_E2E_PRICES.LOW,
) {
  let stalling = false;
  const seller = await host.seller(
    CLI_E2E_OFFERS.PAID,
    price,
    undefined,
    (response: ServerResponse) => {
      if (!stalling) return contractCompletion('ok')(response);
      response.writeHead(200, {
        ...HEADERS,
        'content-type': 'text/event-stream',
      });
      response.write(chunk(HALF_ANSWER));
    },
  );
  return {
    ...seller,
    stall: (value: boolean) => {
      stalling = value;
    },
    asked: (content: string) =>
      seller.engine.seen.filter((entry) => entry.body.includes(content)).length,
  };
}
export type CuttingSeller = Awaited<ReturnType<typeof cuttingSeller>>;

export function sellerChoice(
  seller: Pick<Seller, 'role'>,
  price: CliE2ePrice = CLI_E2E_PRICES.LOW,
): BuyerSellerChoice {
  const listed = (usd: string) =>
    grossAtomicPerMtok(usdcToAtomic(usd).toString(), PROTOCOL_FEE.bps);
  return {
    owner: seller.role.owner,
    nodeId: seller.role.nodeId,
    modelId: CLI_E2E_MODEL,
    variant: null,
    quantization: null,
    contextTokens: CLI_E2E_CONTEXT_TOKENS,
    expiresAt: Date.now() + 10 * 60_000,
    inputAtomicPerMtok: listed(price.input),
    outputAtomicPerMtok: listed(price.output),
  };
}

export async function killDuringAnswer(
  buyer: Buyer,
  sellers: readonly CuttingSeller[],
  moment: CutMoment,
  content: string,
) {
  const half = moment === CUT_MOMENTS.HALF;
  for (const seller of sellers) seller.stall(half);
  await Promise.all(
    sellers.map((seller) =>
      buyer.readUntil(
        content,
        half ? HALF_ANSWER : LAST_WORD,
        sellerChoice(seller),
      ),
    ),
  );
  const killed = await buyer.current().stop('SIGKILL');
  assert.equal(killed.signal, 'SIGKILL');
  for (const seller of sellers) seller.stall(false);
}

export async function sellerRow(buyer: Buyer, seller: Pick<Seller, 'role'>) {
  return (await buyer.pool()).find(
    (entry) => entry.terms.sellerNodeId === seller.role.nodeId,
  );
}

export async function answeredBy(
  buyer: Buyer,
  seller: Pick<Seller, 'role'>,
  content: string,
) {
  const deadline = Date.now() + STALE_CONNECTION_MS;
  for (;;) {
    const reply = await buyer.ask(content, sellerChoice(seller));
    if (reply.status === 200 || Date.now() > deadline) return reply;
    assert.equal(reply.neverSent, true, JSON.stringify(reply));
    await delay(RETRY_MS);
  }
}

export async function killBeforeChannelRecord(
  buyer: Buyer,
  seller: Pick<Seller, 'role'>,
) {
  const killed = await buyer.current().stop('SIGKILL');
  assert.equal(killed.signal, 'SIGKILL');
  const pool = await openBatchBuyerPool({
    paths: batchPoolPathsIn(buyer.home.environment),
    now: Date.now,
    backend: async () => sessionFail(SESSION_CODES.UNAVAILABLE),
  });
  try {
    await pool.begin(
      seller.role.nodeId,
      randomBytes(PAYMENT_SESSION.requestIdBytes).toString('hex'),
    );
  } finally {
    await pool.dispose();
  }
}
