import assert from 'node:assert/strict';
import { test } from 'node:test';

import { DEVNET, DEVNET_USDC } from '@gyblos/config/network';
import { composerFigures } from '@gyblos/desktop/composer-funding';
import { fundingHandlers } from '@gyblos/desktop/funding-handlers';
import { statusBalanceLabel } from '@gyblos/desktop/status-balance';
import { buyerUsdcBalance } from '@gyblos/node/buyer-funding';
import { BUYER_API } from '@gyblos/protocol/buyer-api';

const payer = '11111111111111111111111111111111';
const url = 'https://example.invalid';
const event = { sender: {}, senderFrame: {} };
const rateLimited = async () =>
  new Response('', { status: 429, headers: { 'retry-after': '0' } });
const dropped = async () => {
  throw new TypeError('fetch failed');
};
const policy = () => ({
  version: BUYER_API.VERSION,
  policyId: 'transient',
  network: DEVNET,
  payer,
  mint: DEVNET_USDC,
  model: 'qwen',
  maxTokens: 256,
  maxAtomic: '0',
});

void test('a rate-limited or dropped balance read is unavailable, never zero', async () => {
  assert.equal(
    await buyerUsdcBalance(payer, url, DEVNET_USDC, rateLimited),
    null,
  );
  assert.equal(await buyerUsdcBalance(payer, url, DEVNET_USDC, dropped), null);
});

void test('a transient balance failure keeps the last verified amount on the status bar', async () => {
  let reads = 0;
  const service = fundingHandlers({
    accepts: () => true,
    fundable: async () => true,
    policy,
    rpcUrl: async () => url,
    balance: (owner, endpoint, mint) =>
      reads++ === 0
        ? Promise.resolve('2000000')
        : buyerUsdcBalance(owner, endpoint, mint, rateLimited),
    resolveOffer: async () => undefined,
    remaining: async () => ({ blocker: null, channelRemainingAtomic: null }),
    copy: () => {},
    open: async () => {},
  });
  const verified = await service.balance(event, []);
  assert.equal(statusBalanceLabel(verified, false).text, '2.00 USDC');
  const transient = await service.balance(event, []);
  assert.equal(transient?.balanceAtomic, null);
  assert.equal(transient?.lastBalanceAtomic, '2000000');
  assert.deepEqual(statusBalanceLabel(transient, false), {
    text: '2.00 USDC · last checked',
    announce: '2.00 USDC, last checked',
  });
});

void test('a transient wallet balance failure keeps the last verified amount in the composer, labelled as last checked', () => {
  const figures = composerFigures({
    balanceAtomic: null,
    lastBalanceAtomic: '2000000',
    heldAtomic: '1000000',
    cap: null,
    blocked: false,
  });
  assert.equal(figures.available, '2.00 · last checked');
  assert.equal(figures.total, '3.00 · last checked');
  assert.equal(figures.held, '1.00');
});
