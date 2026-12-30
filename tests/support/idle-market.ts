import assert from 'node:assert/strict';
import type { TestContext } from 'node:test';

import { requotedPaidAttempt } from '@gyblos/buyer/paid-attempt';
import { BUYER_IDLE_CLOSES } from '@gyblos/config/batch-session';
import type { createBuyerSessionPool } from '@gyblos/node/buyer-session-pool';
import { poolWalletFunding } from '@gyblos/node/buyer-wallet-check';
import { inspectBatchPool } from '@gyblos/payments-upto/batch-session';

import { multisellerLoopback } from './multiseller-session';

export const DEPOSIT = 20_000;

export async function idleMarket(
  t: TestContext,
  deposits: number,
  sellers = ['34', '56', '78', '9a'],
) {
  const sent = (name: string) =>
    loopback.rigs.flatMap((rig) => rig.calls).filter((call) => call === name)
      .length;
  const wallet: Parameters<typeof poolWalletFunding>[0] = async (
    _terms,
    _signal,
    unconfirmed = [],
  ) => {
    const rows = await inspectBatchPool(loopback.paths);
    const signed = unconfirmed.filter(({ channelId }) => {
      const row = rows.find(
        ({ stored }) => stored?.snapshot.channelId === channelId,
      );
      return !loopback.rigs.some(
        ({ terms, calls }) =>
          terms.sellerNodeId === row?.terms.sellerNodeId &&
          calls.includes('deposit'),
      );
    }).length;
    return String(
      DEPOSIT * (deposits - sent('deposit') - signed + sent('refund')),
    );
  };
  const loopback = await multisellerLoopback(
    null,
    String(DEPOSIT),
    poolWalletFunding(wallet),
    {
      buyerNodeId: '12'.repeat(32),
      sellers: sellers.map((byte) => byte.repeat(32)),
    },
    wallet,
  );
  t.after(loopback.close);
  const questions = new Map<string, { ended: AbortSignal; limited: boolean }>();
  const f = {
    ...loopback,
    options: {
      ...loopback.options,
      question: (requestId: string) => questions.get(requestId),
    },
  };
  const [idle, other, third, fourth] = f.offers;
  assert.ok(idle && other && third && fourth);
  const asking =
    (buyer: ReturnType<typeof createBuyerSessionPool>) =>
    async (
      offer: typeof idle,
      first: number,
      beforeRequote: () => Promise<unknown> = async () => {},
      limited = false,
    ) => {
      const ended = new AbortController();
      let quotes = first;
      const winner = async () => {
        if (quotes > first) await beforeRequote();
        const quote = await offer.quote(quotes++);
        questions.set(quote.offer.requestId, { ended: ended.signal, limited });
        return { nodeId: quote.offer.nodeId, quote };
      };
      return requotedPaidAttempt(
        ({ quote }) => buyer.execute(quote, offer.input, t.signal),
        await winner(),
        winner,
      ).finally(() => ended.abort());
    };
  const duringRelease = (run: () => Promise<unknown>, rig = f.a) => {
    const { observe } = rig.sellerOptions;
    let observed = 0;
    rig.sellerOptions.observe = async (id) => {
      if (++observed === 2) await run();
      return observe(id);
    };
  };
  const fund = () => void deposits++;
  return {
    f,
    sent,
    fund,
    questions,
    idle,
    other,
    third,
    fourth,
    asking,
    duringRelease,
  };
}

export const switchingMarket = (t: TestContext) =>
  idleMarket(
    t,
    1,
    Array.from({ length: BUYER_IDLE_CLOSES.maxCloses + 3 }, (_, index) =>
      (0x34 + index).toString(16),
    ),
  );
