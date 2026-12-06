import assert from 'node:assert/strict';
import { test } from 'node:test';

import * as retiring from '@gyblos/buyer/session-retirement';
import { batchSessionPathsIn } from '@gyblos/config';
import { parseBuyerRoutingPolicy } from '@gyblos/core/buyer-routing';
import { BATCH_CHANNEL_STATUS } from '@gyblos/payments-upto/batch-session';
import { P2P_ROLES } from '@gyblos/protocol/constants';
import type { PaymentSessionTerms } from '@gyblos/protocol/payment-session';

import { batchQuote } from './support/batch-quote';
import {
  advancedTerms,
  market,
  none,
  POOL,
  retire,
  run,
  SINGLE,
} from './support/session-retirement';

void test('a channel found settled early during the final reuse check refuses the request before it is sent', async () => {
  const { UnsentSellerChoiceError } =
    await import('@gyblos/node/buyer-session');
  const { SESSION_CODES } = await import('@gyblos/protocol/payment-session');
  const state: retiring.RetirementState = {};
  const read = retiring.observe(
    state,
    { observeChannel: async () => BATCH_CHANNEL_STATUS.ADVANCED },
    'http://127.0.0.1:9',
  );
  const { quote } = await batchQuote();
  const signal = new AbortController().signal;
  const paths = batchSessionPathsIn(
    { GYBLOS_HOME: '/nonexistent' },
    P2P_ROLES.BUYER,
  );
  const terms: PaymentSessionTerms = {
    buyer: 'buyer',
    buyerNodeId: 'buyer node',
    owner: 'owner',
    sellerNodeId: quote.offer.nodeId,
    network: 'network',
    mint: 'mint',
    payTo: 'pay to',
    feePayer: 'fee payer',
    authorizer: 'authorizer',
    treasury: 'treasury',
    protocolFeeBps: 0,
    withdrawDelaySeconds: 900,
    depositAtomic: '1',
    expiresAt: 1,
  };
  const { checkReusableChannel } = retiring.channels(
    state,
    async (_quote: typeof quote, current: AbortSignal) => {
      await read(paths, terms, 'channel', current);
    },
    async () => undefined,
  );
  await assert.rejects(
    checkReusableChannel(quote, signal),
    (error) =>
      error instanceof UnsentSellerChoiceError &&
      error.code === SESSION_CODES.STATUS_UNKNOWN &&
      error.nodeId === quote.offer.nodeId,
  );
  await checkReusableChannel(quote, signal);
});

void test('an unrelated channel check failure is never replaced by an earlier retirement of the same seller', async () => {
  const state: retiring.RetirementState = {};
  const { quote } = await batchQuote();
  const observe = retiring.observe(
    state,
    { observeChannel: async () => BATCH_CHANNEL_STATUS.ADVANCED },
    'http://127.0.0.1:9',
  );
  await observe(
    batchSessionPathsIn({ GYBLOS_HOME: '/nonexistent' }, P2P_ROLES.BUYER),
    {
      buyer: 'buyer',
      buyerNodeId: 'buyer node',
      owner: 'owner',
      sellerNodeId: quote.offer.nodeId,
      network: 'network',
      mint: 'mint',
      payTo: 'pay to',
      feePayer: 'fee payer',
      authorizer: 'authorizer',
      treasury: 'treasury',
      protocolFeeBps: 0,
      withdrawDelaySeconds: 900,
      depositAtomic: '1',
      expiresAt: 1,
    },
    'picker channel',
    new AbortController().signal,
  );
  const failing = retiring.check(state, async (_quote: typeof quote) => {
    throw new Error('synthetic unrelated failure');
  });
  await assert.rejects(failing(quote), /synthetic unrelated failure/);
});

void test('the final reuse check refuses a channel already retired even when its detection was consumed', async () => {
  const { UnsentSellerChoiceError } =
    await import('@gyblos/node/buyer-session');
  const { SESSION_CODES } = await import('@gyblos/protocol/payment-session');
  const state: retiring.RetirementState = {};
  const { quote } = await batchQuote();
  await retire(state, quote.offer.nodeId, 'retired channel');
  await retiring.check(state, async (_quote: typeof quote) => {})(quote);
  const { checkReusableChannel } = retiring.channels(
    state,
    async (_quote: typeof quote) => {},
    async () => 'retired channel',
  );
  await assert.rejects(
    checkReusableChannel(quote),
    (error) =>
      error instanceof UnsentSellerChoiceError &&
      error.code === SESSION_CODES.STATUS_UNKNOWN,
  );
});

void test('a seller whose first replacement is still unfunded stays selectable until that replacement is funded', async (t) => {
  const { renewBatchSession } =
    await import('@gyblos/payments-upto/batch-session');
  const { sessionRig } = await import('./support/batch-session');
  const rig = await sessionRig();
  t.after(rig.dispose);
  await rig.open();
  await rig.serve(1, '40');
  const channelId = rig.buyer.snapshot().channelId!;
  await rig.buyer.dispose();
  await renewBatchSession({
    paths: rig.buyerOptions.paths,
    expectedChannelId: channelId,
    terms: {
      ...rig.terms,
      depositAtomic: '960',
      expiresAt: rig.terms.expiresAt + 1,
    },
    now: rig.now,
    observe: async () => assert.fail('a retired channel is not observed'),
    totalBudgetAtomic: '1000',
    retire: true,
  });
  const environment = { GYBLOS_HOME: rig.root };
  const state: retiring.RetirementState = {};
  await retire(state, rig.terms.sellerNodeId, channelId);
  assert.deepEqual(
    [...(await retiring.journalExcluded(state, environment))],
    [],
  );
});
