// Synthetic budgets and services only: the desktop "When a channel runs out" choice and its in-chat states.
import assert from 'node:assert/strict';
import test from 'node:test';

import { DEVNET, DEVNET_USDC } from '@gyblos/config';
import { whenExhaustedSummary } from '@gyblos/desktop/when-exhausted';
import { X402Budget } from '@gyblos/desktop/x402-budget';
import { createX402Handlers } from '@gyblos/desktop/x402-handlers';
import { parseX402Result, X402_ACTION } from '@gyblos/desktop/x402-model';
import { automaticBuyer } from '@gyblos/desktop/x402-startup';
import { CHANNEL_WHEN_EXHAUSTED } from '@gyblos/node/buyer-init-constants';
import type { BuyerApiPolicy } from '@gyblos/protocol/buyer-api';

import { devnetClient } from './support/desktop-network';

const CONTINUE = {
  whenExhausted: CHANNEL_WHEN_EXHAUSTED.CONTINUE,
  continueBudgetAtomic: '5000000',
};
function singleChannel(): BuyerApiPolicy {
  return {
    version: 1,
    policyId: '00000000-0000-4000-8000-000000000001',
    model: 'qwen3-0.6b',
    maxTokens: 128,
    maxAtomic: '500',
    depositAtomic: '1000000',
    lifetimeMs: 3600000,
    renewalBudgetAtomic: '5000000',
    network: DEVNET,
    mint: DEVNET_USDC,
    payer: '11111111111111111111111111111111',
  };
}
function runtime(settings: unknown = CONTINUE) {
  const budget = new X402Budget({
    read: async () => undefined,
    write: async () => {},
  });
  const checked = singleChannel();
  const client = devnetClient(budget, async () => Response.json(checked));
  let current = settings;
  const writes: unknown[] = [];
  let starts = 0;
  let stops = 0;
  const service = {
    start: async () => {
      starts++;
      return {
        url: 'http://127.0.0.1:8090/v1/chat/completions',
        token: 'synthetic-private-token',
      };
    },
    stop: async () => {},
    stopWhenIdle: async () => {
      stops++;
      return true;
    },
    setWhenExhausted: async (setting: unknown) => {
      writes.push(setting);
      current =
        setting && typeof setting === 'object' && 'budgetAtomic' in setting
          ? {
              whenExhausted: CHANNEL_WHEN_EXHAUSTED.CONTINUE,
              continueBudgetAtomic: setting.budgetAtomic,
            }
          : {
              whenExhausted: (setting as { mode: string }).mode,
              continueBudgetAtomic: null,
            };
    },
    readChannelSettings: async () => current,
    close: async () => {},
  };
  const buyer = automaticBuyer(service, client, budget);
  return {
    buyer,
    budget,
    client,
    checked,
    writes,
    starts: () => starts,
    stops: () => stops,
  };
}

void test('a managed single-channel buyer reports its "when a channel runs out" choice after connecting', async () => {
  const r = runtime();
  await r.buyer.start();
  assert.deepEqual(r.buyer.channelSettings(), CONTINUE);
  await r.buyer.close();
});

void test('an unreadable or invalid choice is not reported', async () => {
  for (const settings of [
    null,
    { whenExhausted: 'later', continueBudgetAtomic: null },
    { whenExhausted: CHANNEL_WHEN_EXHAUSTED.CONTINUE, continueBudgetAtomic: null },
    { whenExhausted: CHANNEL_WHEN_EXHAUSTED.ASK, continueBudgetAtomic: '1' },
  ]) {
    const r = runtime(settings);
    await r.buyer.start();
    assert.equal(r.buyer.channelSettings(), undefined);
    await r.buyer.close();
  }
});

void test('changing the choice stops the idle buyer, writes one setting and reads it back', async () => {
  const r = runtime();
  await r.buyer.start();
  await r.buyer.configureWhenExhausted(
    { mode: CHANNEL_WHEN_EXHAUSTED.ASK },
    r.checked.policyId,
  );
  assert.deepEqual(r.writes, [{ mode: CHANNEL_WHEN_EXHAUSTED.ASK }]);
  assert.equal(r.stops(), 1);
  assert.equal(r.starts(), 2);
  assert.deepEqual(r.buyer.channelSettings(), {
    whenExhausted: CHANNEL_WHEN_EXHAUSTED.ASK,
    continueBudgetAtomic: null,
  });
  await r.buyer.configureWhenExhausted(
    { mode: CHANNEL_WHEN_EXHAUSTED.CONTINUE, budgetAtomic: '12000000' },
    r.checked.policyId,
  );
  assert.deepEqual(r.buyer.channelSettings(), {
    whenExhausted: CHANNEL_WHEN_EXHAUSTED.CONTINUE,
    continueBudgetAtomic: '12000000',
  });
  await r.buyer.close();
});

void test('a continue limit below one channel deposit is refused before the buyer stops', async () => {
  const r = runtime();
  await r.buyer.start();
  await assert.rejects(
    r.buyer.configureWhenExhausted(
      { mode: CHANNEL_WHEN_EXHAUSTED.CONTINUE, budgetAtomic: '999999' },
      r.checked.policyId,
    ),
    /at least one channel deposit/,
  );
  assert.equal(r.stops(), 0);
  assert.deepEqual(r.writes, []);
  await r.buyer.close();
});

void test('the bridge validates the choice and reports it in the buyer status', async () => {
  const r = runtime();
  const frame = {};
  const handle = createX402Handlers(
    r.client,
    r.budget,
    { contents: frame, mainFrame: () => frame, destroyed: () => false },
    async () => {},
    r.buyer,
  );
  const run = (input: Record<string, unknown>) =>
    handle({ sender: frame, senderFrame: frame }, [input]);
  const status = parseX402Result(await run({ action: X402_ACTION.STATUS }));
  assert.deepEqual(status.channels, CONTINUE);
  for (const setting of [
    { mode: 'later' },
    { mode: CHANNEL_WHEN_EXHAUSTED.ASK, budgetAtomic: '5000000' },
    { mode: CHANNEL_WHEN_EXHAUSTED.CONTINUE },
    { mode: CHANNEL_WHEN_EXHAUSTED.CONTINUE, budgetAtomic: '-1' },
  ]) {
    const refused = await run({
      action: X402_ACTION.CONFIGURE_WHEN_EXHAUSTED,
      policyId: r.checked.policyId,
      setting,
    });
    assert.ok(refused.error, JSON.stringify(setting));
  }
  assert.deepEqual(r.writes, []);
  const saved = parseX402Result(
    await run({
      action: X402_ACTION.CONFIGURE_WHEN_EXHAUSTED,
      policyId: r.checked.policyId,
      setting: { mode: CHANNEL_WHEN_EXHAUSTED.STOP },
    }),
  );
  assert.equal(saved.error, undefined);
  assert.deepEqual(saved.channels, {
    whenExhausted: CHANNEL_WHEN_EXHAUSTED.STOP,
    continueBudgetAtomic: null,
  });
  await r.buyer.close();
});

void test('Limits summarizes the choice read-only and points to Settings', () => {
  assert.equal(
    whenExhaustedSummary(CONTINUE),
    'Continue with the same seller · 5.00 USDC limit · Managed in Settings',
  );
  assert.equal(
    whenExhaustedSummary({
      whenExhausted: CHANNEL_WHEN_EXHAUSTED.CONTINUE,
      continueBudgetAtomic: '12500000',
    }),
    'Continue with the same seller · 12.50 USDC limit · Managed in Settings',
  );
  assert.equal(
    whenExhaustedSummary({
      whenExhausted: CHANNEL_WHEN_EXHAUSTED.ASK,
      continueBudgetAtomic: null,
    }),
    'Ask me · Managed in Settings',
  );
  assert.equal(
    whenExhaustedSummary({
      whenExhausted: CHANNEL_WHEN_EXHAUSTED.STOP,
      continueBudgetAtomic: null,
    }),
    'Stop: only use my current channel · Managed in Settings',
  );
  assert.equal(whenExhaustedSummary(undefined), undefined);
});
