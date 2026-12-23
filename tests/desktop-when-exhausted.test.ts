import assert from 'node:assert/strict';
import test from 'node:test';

import { CHAT_FAILURE } from '@gyblos/desktop/constants';
import { NEVER_SENT_REASON } from '@gyblos/desktop/never-sent';
import { X402Budget } from '@gyblos/desktop/x402-budget';
import { createX402Handlers } from '@gyblos/desktop/x402-handlers';
import { parseX402Result, X402_ACTION } from '@gyblos/desktop/x402-model';
import { automaticBuyer } from '@gyblos/desktop/x402-startup';
import { CHANNEL_WHEN_EXHAUSTED } from '@gyblos/node/buyer-init-constants';
import { BUYER_API } from '@gyblos/protocol/buyer-api';
import { SESSION_CODES } from '@gyblos/protocol/payment-session';

import { devnetClient } from './support/desktop-network';
import { budget, token } from './support/desktop-paid-chat';
import {
  ASK,
  CONTINUE,
  singleChannel,
  STOP,
} from './support/desktop-when-exhausted';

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
              maxChannels: 5,
            }
          : {
              whenExhausted: (setting as { mode: string }).mode,
              continueBudgetAtomic: null,
              maxChannels: 5,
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
    {
      whenExhausted: CHANNEL_WHEN_EXHAUSTED.CONTINUE,
      continueBudgetAtomic: null,
    },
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
    maxChannels: 5,
  });
  await r.buyer.configureWhenExhausted(
    { mode: CHANNEL_WHEN_EXHAUSTED.CONTINUE, budgetAtomic: '12000000' },
    r.checked.policyId,
  );
  assert.deepEqual(r.buyer.channelSettings(), {
    whenExhausted: CHANNEL_WHEN_EXHAUSTED.CONTINUE,
    continueBudgetAtomic: '12000000',
    maxChannels: 5,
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
    /must cover one channel deposit/,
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
    maxChannels: 5,
  });
  await r.buyer.close();
});

for (const [settings, code, reason, automatic] of [
  [ASK, SESSION_CODES.REPLACEMENT_REQUIRED, CHAT_FAILURE.CHANNEL_ASK],
  [STOP, SESSION_CODES.REPLACEMENT_REQUIRED, CHAT_FAILURE.CHANNEL_STOP],
  [CONTINUE, SESSION_CODES.LIMIT, CHAT_FAILURE.CONTINUE_LIMIT],
  [
    CONTINUE,
    SESSION_CODES.REPLACEMENT_REQUIRED,
    SESSION_CODES.REPLACEMENT_REQUIRED,
  ],
  [ASK, SESSION_CODES.LIMIT, NEVER_SENT_REASON.LIMIT],
  [STOP, SESSION_CODES.LIMIT, NEVER_SENT_REASON.LIMIT],
  [
    null,
    SESSION_CODES.REPLACEMENT_REQUIRED,
    SESSION_CODES.REPLACEMENT_REQUIRED,
  ],
  [null, SESSION_CODES.LIMIT, NEVER_SENT_REASON.LIMIT],
  [
    ASK,
    SESSION_CODES.REPLACEMENT_REQUIRED,
    SESSION_CODES.REPLACEMENT_REQUIRED,
    false,
  ],
  [
    STOP,
    SESSION_CODES.REPLACEMENT_REQUIRED,
    SESSION_CODES.REPLACEMENT_REQUIRED,
    false,
  ],
] as const) {
  void test(`a never-sent ${code} under ${settings?.whenExhausted ?? 'no choice'}${automatic === false ? ' with automatic channels off' : ''} becomes ${reason}`, async () => {
    const policy = {
      ...singleChannel(),
      maxAtomic: '100',
      ...(automatic === false && { automaticChannels: false }),
    };
    const budget = new X402Budget({
      read: async () => undefined,
      write: async () => {},
    });
    const client = devnetClient(budget, async (_url, options) => {
      if (options?.method !== 'POST') return Response.json(policy);
      return Response.json(
        {
          error: {
            code,
            message: 'REMOTE_ERROR_CANARY',
            [BUYER_API.NEVER_SENT_FIELD]: true,
            [BUYER_API.UNCHARGED_FIELD]: true,
          },
        },
        { status: 503 },
      );
    });
    const frame = {};
    const handle = createX402Handlers(
      client,
      budget,
      { contents: frame, mainFrame: () => frame, destroyed: () => false },
      async () => {},
      { start: async () => {}, channelSettings: () => settings ?? undefined },
      undefined,
      undefined,
      (id) =>
        id === 'confirmed'
          ? {
              nodeId: 'a'.repeat(64),
              owner: policy.payer,
              modelId: policy.model,
              variant: null,
              quantization: null,
              contextTokens: 2048,
              inputAtomicPerMtok: '30',
              outputAtomicPerMtok: '90',
              expiresAt: Date.now() + 60000,
            }
          : undefined,
    );
    try {
      await client.connect(
        'http://127.0.0.1:8090/v1/chat/completions',
        'synthetic-operator-token',
        true,
      );
      await client.authorize('100');
      const result = parseX402Result(
        await handle({ sender: frame, senderFrame: frame }, [
          {
            action: X402_ACTION.SEND,
            id: 'synthetic-paid',
            offerId: 'confirmed',
            shownPrices: {
              inputAtomicPerMtok: '30',
              outputAtomicPerMtok: '90',
            },
            policyId: policy.policyId,
            prompt: 'synthetic',
          },
        ]),
      );
      assert.equal(result.failureReason, reason);
      assert.doesNotMatch(JSON.stringify(result), /REMOTE_ERROR_CANARY/);
      assert.equal(result.summary.blocked, false);
    } finally {
      await client.close();
    }
  });
}
