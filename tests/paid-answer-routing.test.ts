import assert from 'node:assert/strict';
import { test, type TestContext } from 'node:test';

import type { SessionState } from '@gyblos/buyer/session-manager';
import { ExpiredFundedQuoteError } from '@gyblos/node/batch-buyer';
import { InsufficientWalletBalanceError } from '@gyblos/node/buyer-paid-error';
import type { BuyerRouteSelection } from '@gyblos/node/buyer-routing';
import { BATCH_CHANNEL } from '@gyblos/protocol/batch-channel';
import type { SignedOfferV2 } from '@gyblos/protocol/control-types';
import { PAID_EXECUTION_CODES } from '@gyblos/protocol/paid/constants';

import {
  portsFor,
  routeSetup,
  type RoutedPorts,
} from './support/requote-routed';

const LONGEST = BATCH_CHANNEL.maxOutputTokens;
const STANDARD = BATCH_CHANNEL.standardOutputTokens;
const IDLE = { blocker: null, channelRemainingAtomic: null };
const TIGHT = 'a'.repeat(64);
const ROOMY = 'b'.repeat(64);

async function routing(t: TestContext, maxTokens: number) {
  const setup = await routeSetup(t);
  const input = {
    messages: [{ role: 'user' as const, content: 'x'.repeat(20_000) }],
    maxTokens,
  };
  const offered = (
    nodeId: string,
    contextTokens: number,
    tokens = maxTokens,
    meteringMode: SignedOfferV2['offer']['meteringMode'] = setup.first.offer
      .meteringMode,
  ): SignedOfferV2 => ({
    ...setup.first,
    offer: {
      ...setup.first.offer,
      nodeId,
      meteringMode,
      maxTokens: tokens,
      maxAtomic: '1000000000',
      model: { ...setup.first.offer.model, contextTokens },
    },
  });
  const ports = (
    quotes: SignedOfferV2[],
    execute: RoutedPorts['manager']['execute'],
  ) => {
    const routes: Pick<BuyerRouteSelection, 'question'>[] = [];
    const state: SessionState = { selections: new Map(), sending: new Map() };
    const routed = portsFor(
      setup,
      {
        unresolved: async () => false,
        preflight: async () => {},
        checkChannel: async () => {},
        execute,
        pinned: async () => IDLE,
        retired: async () => IDLE,
      },
      {
        selection: setup.request.selection,
        maxTokens,
        dispatch: { paid: false, dispatched: false },
      },
      state,
      routes,
      {
        sellers: quotes.map((quote) => ({ nodeId: quote.offer.nodeId, quote })),
        input,
        question: { maxTokens, inputTokens: async () => 5_000 },
      },
    );
    return { routed, routes };
  };
  return { setup, offered, ports };
}
const unused = async (): Promise<never> => {
  throw new Error('nothing is executed');
};

for (const maxTokens of [STANDARD, LONGEST])
  void test(`a seller with room for a standard answer goes before one that would cut it, asking ${maxTokens}`, async (t) => {
    const { setup, offered, ports } = await routing(t, maxTokens);
    const chosen = async (...quotes: SignedOfferV2[]) =>
      (
        await ports(quotes, unused).routed.select(
          new Set(),
          new AbortController().signal,
          { priceCeilings: setup.request.priceCeilings },
        )
      ).nodeId;
    const tight = offered(TIGHT, 8_000);
    const roomy = offered(ROOMY, 131_072);
    assert.equal(await chosen(tight, roomy), ROOMY);
    assert.equal(await chosen(roomy, tight), ROOMY);
    assert.equal(await chosen(tight), TIGHT);
    assert.equal(await chosen(offered(ROOMY, 40_000), tight), ROOMY);
  });

void test('a wallet that cannot cover the long quote is asked for a standard one on the same route', async (t) => {
  const { setup, offered, ports } = await routing(t, LONGEST);
  const long = offered(TIGHT, 131_072);
  const standard = offered(TIGHT, 131_072, STANDARD);
  const sent: number[] = [];
  const { routed, routes } = ports([standard], async (quote, input) => {
    sent.push(input.maxTokens);
    if (quote === long)
      throw new InsufficientWalletBalanceError({
        required_atomic: '50000',
        balance_atomic: '10000',
        network: setup.first.offer.network,
        mint: setup.first.offer.mint,
        deposit_address: 'test-deposit-address',
      });
    throw new Error('the standard answer was sent');
  });
  await assert.rejects(
    routed.paid(
      { nodeId: TIGHT, quote: long },
      new AbortController().signal,
      () => {},
    ),
    /the standard answer was sent/,
  );
  assert.deepEqual(sent, [LONGEST, STANDARD]);
  assert.deepEqual(
    routes.map(({ question }) => question?.maxTokens),
    [STANDARD],
  );
});

void test('an expired long quote is renewed for the same length', async (t) => {
  const { offered, ports } = await routing(t, LONGEST);
  const long = offered(TIGHT, 131_072);
  const renewed = offered(TIGHT, 131_072);
  const { routed, routes } = ports([renewed], async (quote) => {
    if (quote === long)
      throw new ExpiredFundedQuoteError(PAID_EXECUTION_CODES.EXPIRED);
    throw new Error('the renewed quote was used');
  });
  await assert.rejects(
    routed.paid(
      { nodeId: TIGHT, quote: long },
      new AbortController().signal,
      () => {},
    ),
    /the renewed quote was used/,
  );
  assert.deepEqual(
    routes.map(({ question }) => question?.maxTokens),
    [LONGEST],
  );
});
