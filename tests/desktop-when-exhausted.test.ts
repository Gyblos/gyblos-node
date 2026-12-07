import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';

import { DEVNET, DEVNET_USDC } from '@gyblos/config';
import {
  parseChatArchive,
  projectChatArchive,
  restoreChatArchive,
} from '@gyblos/desktop/chat-archive-model';
import { ChatController } from '@gyblos/desktop/chat-controller';
import { responseDetailsAvailable } from '@gyblos/desktop/chat-state';
import { CHAT_FAILURE } from '@gyblos/desktop/constants';
import { pinnedFundingNotice } from '@gyblos/desktop/funding-model';
import {
  EXHAUSTED_COPY,
  EXHAUSTED_VIEW,
  exhaustedView,
  whenExhaustedSummary,
} from '@gyblos/desktop/when-exhausted';
import { X402Budget } from '@gyblos/desktop/x402-budget';
import { createX402Handlers } from '@gyblos/desktop/x402-handlers';
import { parseX402Result, X402_ACTION } from '@gyblos/desktop/x402-model';
import { automaticBuyer } from '@gyblos/desktop/x402-startup';
import { CHANNEL_WHEN_EXHAUSTED } from '@gyblos/node/buyer-init-constants';
import { desktopOpening } from '@gyblos/node/desktop-opening';
import { BUYER_API, type BuyerApiPolicy } from '@gyblos/protocol/buyer-api';
import { SESSION_CODES } from '@gyblos/protocol/payment-session';

import { model as archiveModel } from './support/chat-archive-fixture';
import { devnetClient } from './support/desktop-network';
import {
  budget,
  policy as paidPolicy,
  reply,
  token,
} from './support/desktop-paid-chat';

const CONTINUE = {
  whenExhausted: CHANNEL_WHEN_EXHAUSTED.CONTINUE,
  continueBudgetAtomic: '5000000',
};
const ASK = {
  whenExhausted: CHANNEL_WHEN_EXHAUSTED.ASK,
  continueBudgetAtomic: null,
};
const STOP = {
  whenExhausted: CHANNEL_WHEN_EXHAUSTED.STOP,
  continueBudgetAtomic: null,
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

for (const [settings, code, reason] of [
  [ASK, SESSION_CODES.REPLACEMENT_REQUIRED, CHAT_FAILURE.CHANNEL_ASK],
  [STOP, SESSION_CODES.REPLACEMENT_REQUIRED, CHAT_FAILURE.CHANNEL_STOP],
  [CONTINUE, SESSION_CODES.LIMIT, CHAT_FAILURE.CONTINUE_LIMIT],
  [
    CONTINUE,
    SESSION_CODES.REPLACEMENT_REQUIRED,
    SESSION_CODES.REPLACEMENT_REQUIRED,
  ],
  [ASK, SESSION_CODES.LIMIT, CHAT_FAILURE.NOT_SENT],
  [STOP, SESSION_CODES.LIMIT, CHAT_FAILURE.NOT_SENT],
  [
    null,
    SESSION_CODES.REPLACEMENT_REQUIRED,
    SESSION_CODES.REPLACEMENT_REQUIRED,
  ],
  [null, SESSION_CODES.LIMIT, CHAT_FAILURE.NOT_SENT],
] as const) {
  void test(`a never-sent ${code} under ${settings?.whenExhausted ?? 'no choice'} becomes ${reason}`, async () => {
    const policy = { ...singleChannel(), maxAtomic: '100' };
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

void test('a pinned send reaches the chat when the buyer will refuse it for the exhausted-channel choice', () => {
  const policy = singleChannel();
  const exhausted = {
    network: DEVNET,
    payer: policy.payer,
    balanceAtomic: '5000000',
    faucetAvailable: false,
    channelId: '4a1MyY9afvdYYH3Ybqb82aNyYyH3D53zM4RcRVHzxjGf',
    channelRemainingAtomic: '40',
  } as const;
  const replacement = {
    ...exhausted,
    channelBlocker: SESSION_CODES.REPLACEMENT_REQUIRED,
  };
  const limit = {
    ...exhausted,
    channelId: undefined,
    channelRemainingAtomic: null,
    channelBlocker: SESSION_CODES.LIMIT,
  };
  assert.equal(
    pinnedFundingNotice(replacement, policy, undefined, ASK),
    undefined,
  );
  assert.equal(
    pinnedFundingNotice(replacement, policy, undefined, STOP),
    undefined,
  );
  assert.equal(
    pinnedFundingNotice(limit, policy, undefined, CONTINUE),
    undefined,
  );
  assert.ok(pinnedFundingNotice(replacement, policy, undefined, CONTINUE));
  assert.ok(pinnedFundingNotice(replacement, policy));
  assert.ok(pinnedFundingNotice(limit, policy, undefined, ASK));
  assert.ok(pinnedFundingNotice(limit, policy));
  assert.ok(
    pinnedFundingNotice(
      { ...replacement, channelId: undefined, switchingAtomic: '1000000' },
      policy,
      undefined,
      ASK,
    ),
  );
  for (const channelBlocker of [
    SESSION_CODES.STATUS_UNKNOWN,
    SESSION_CODES.CLOSED,
    SESSION_CODES.EXPIRED,
  ])
    assert.ok(
      pinnedFundingNotice(
        { ...replacement, channelBlocker },
        policy,
        undefined,
        ASK,
      ),
    );
});

void test('the Ask me confirmation is posted once, beside the armed intent of that turn only', async (t) => {
  const home = await mkdtemp(join(tmpdir(), 'gyb-desktop-confirm-'));
  t.after(() => rm(home, { recursive: true, force: true }));
  const policy = { ...singleChannel(), maxAtomic: '100' };
  const budget = new X402Budget(
    { read: async () => undefined, write: async () => {} },
    desktopOpening({ GYBLOS_HOME: home }),
  );
  const bodies: Record<string, unknown>[] = [];
  const client = devnetClient(budget, async (_url, options) => {
    if (options?.method !== 'POST') return Response.json(policy);
    bodies.push(JSON.parse(String(options.body)));
    return Response.json(
      {
        error: {
          code: SESSION_CODES.REPLACEMENT_REQUIRED,
          message: 'synthetic',
          [BUYER_API.NEVER_SENT_FIELD]: true,
        },
      },
      { status: 400 },
    );
  });
  const frame = {};
  const handle = createX402Handlers(
    client,
    budget,
    { contents: frame, mainFrame: () => frame, destroyed: () => false },
    async () => {},
    { start: async () => {}, channelSettings: () => ASK },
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
  t.after(() => client.close());
  await client.connect(
    'http://127.0.0.1:8090/v1/chat/completions',
    'synthetic-operator-token',
    true,
  );
  await client.authorize('100');
  const send = (id: string, fields: Record<string, unknown>) =>
    handle({ sender: frame, senderFrame: frame }, [
      {
        action: X402_ACTION.SEND,
        id,
        offerId: 'confirmed',
        policyId: policy.policyId,
        prompt: 'synthetic',
        ...fields,
      },
    ]).then(parseX402Result);
  assert.equal(
    (await send('first-turn', {})).failureReason,
    CHAT_FAILURE.CHANNEL_ASK,
  );
  assert.equal(
    (await send('confirmed-turn', { replacementConfirmed: true }))
      .failureReason,
    CHAT_FAILURE.CHANNEL_ASK,
  );
  assert.equal(bodies.length, 2);
  assert.equal(bodies[0]![BUYER_API.REPLACEMENT_CONFIRMED_FIELD], undefined);
  assert.equal(bodies[1]![BUYER_API.REPLACEMENT_CONFIRMED_FIELD], true);
  assert.equal(typeof bodies[1]![BUYER_API.OPENING_INTENT_FIELD], 'string');
  assert.notEqual(
    bodies[1]![BUYER_API.OPENING_INTENT_FIELD],
    bodies[0]![BUYER_API.OPENING_INTENT_FIELD],
  );
  for (const replacementConfirmed of [false, 'yes', 1]) {
    const refused = await send('refused-' + String(replacementConfirmed), {
      replacementConfirmed,
    });
    assert.ok(refused.error);
  }
  assert.equal(bodies.length, 2);
});

function sellerLabel(nodeId: string) {
  const fingerprint = createHash('sha256').update(nodeId).digest('hex');
  return fingerprint.slice(0, 4) + '…' + fingerprint.slice(-4);
}

void test('a reply that continued on a new channel reports its deposit and seller label', async (t) => {
  const continued = reply();
  Object.assign(continued[BUYER_API.PAYMENT_FIELD].session, {
    continuation: { depositAtomic: '100', sellerNodeId: 'b'.repeat(64) },
  });
  const replies = [reply(), continued];
  const client = devnetClient(budget(), async (_url, options) =>
    options?.method === 'POST'
      ? Response.json(replies.shift())
      : Response.json({
          ...paidPolicy,
          paidAuto: true,
          depositAtomic: '1000000',
          lifetimeMs: 3600000,
        }),
  );
  t.after(() => client.close());
  await client.connect('http://127.0.0.1:8090/v1/chat/completions', token);
  const plain = await client.send('plain-turn', 'test', undefined, 'auto');
  assert.equal(plain.continued, undefined);
  const renewed = await client.send('renewed-turn', 'test', undefined, 'auto');
  assert.deepEqual(renewed.continued, {
    depositAtomic: '100',
    seller: sellerLabel('b'.repeat(64)),
  });
  assert.deepEqual(
    parseX402Result({
      summary: renewed.summary,
      policy: null,
      reply: {
        text: renewed.text,
        model: renewed.model,
        continued: renewed.continued,
      },
    }).reply?.continued,
    renewed.continued,
  );
  for (const invalid of [
    { depositAtomic: '0', seller: 'abcd…ef01' },
    { depositAtomic: '100', seller: '<b>x</b>' },
    { depositAtomic: '100' },
  ])
    assert.throws(() =>
      parseX402Result({
        summary: renewed.summary,
        policy: null,
        reply: { text: 'x', model: paidPolicy.model, continued: invalid },
      }),
    );
});

void test('an exhausted-channel refusal names the pinned seller by its label', async () => {
  const policy = { ...singleChannel(), maxAtomic: '100' };
  const budget = new X402Budget({
    read: async () => undefined,
    write: async () => {},
  });
  const client = devnetClient(budget, async (_url, options) =>
    options?.method === 'POST'
      ? Response.json(
          {
            error: {
              code: SESSION_CODES.LIMIT,
              message: 'synthetic',
              [BUYER_API.NEVER_SENT_FIELD]: true,
            },
          },
          { status: 503 },
        )
      : Response.json(policy),
  );
  const frame = {};
  const handle = createX402Handlers(
    client,
    budget,
    { contents: frame, mainFrame: () => frame, destroyed: () => false },
    async () => {},
    { start: async () => {}, channelSettings: () => CONTINUE },
    undefined,
    undefined,
    () => ({
      nodeId: 'a'.repeat(64),
      owner: policy.payer,
      modelId: policy.model,
      variant: null,
      quantization: null,
      contextTokens: 2048,
      inputAtomicPerMtok: '30',
      outputAtomicPerMtok: '90',
      expiresAt: Date.now() + 60000,
    }),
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
          id: 'limit-turn',
          offerId: 'confirmed',
          policyId: policy.policyId,
          prompt: 'synthetic',
        },
      ]),
    );
    assert.equal(result.failureReason, CHAT_FAILURE.CONTINUE_LIMIT);
    assert.equal(result.seller, sellerLabel('a'.repeat(64)));
  } finally {
    await client.close();
  }
});

void test('a continued answer and an exhausted-channel turn keep their seller across an archive round trip', () => {
  const chat = new ChatController('first', () => 123);
  chat.startPayment(
    'Continued question',
    archiveModel,
    'renewed',
    'a'.repeat(64),
  );
  chat.completePayment('first', 'renewed', 'Answer', archiveModel, undefined, {
    depositAtomic: '1000000',
    seller: 'abcd…ef01',
  });
  chat.startPayment(
    'Refused question',
    archiveModel,
    'refused',
    'a'.repeat(64),
  );
  chat.failPayment(
    'first',
    'refused',
    'synthetic',
    CHAT_FAILURE.CHANNEL_ASK,
    'abcd…ef01',
  );
  const archive = projectChatArchive(chat.getSnapshot());
  assert.ok(archive);
  const messages = restoreChatArchive(archive).sessions[0]!.messages;
  assert.equal(messages[1]?.continuedDepositAtomic, '1000000');
  assert.equal(messages[1]?.seller, 'abcd…ef01');
  assert.equal(messages[3]?.failureReason, CHAT_FAILURE.CHANNEL_ASK);
  assert.equal(messages[3]?.seller, 'abcd…ef01');
  const [session] = archive.sessions;
  const replaced = (change: (message: object) => object) =>
    parseChatArchive({
      ...archive,
      sessions: [
        {
          ...session,
          messages: session!.messages.map((message, index) =>
            index === 1 ? change(message) : message,
          ),
        },
      ],
    });
  assert.equal(
    replaced((message) => ({ ...message, seller: 'Seller <b>' })),
    null,
  );
  assert.equal(
    replaced((message) => ({ ...message, continuedDepositAtomic: '0' })),
    null,
  );
  assert.equal(
    replaced((message) =>
      Object.fromEntries(
        Object.entries(message).filter(([key]) => key !== 'seller'),
      ),
    ),
    null,
  );
});

void test('the in-chat states use the approved copy and follow the current choice', () => {
  assert.equal(
    EXHAUSTED_COPY.continued('abcd…ef01', '1000000'),
    'Continued with a new 1.00 USDC channel with abcd…ef01.',
  );
  assert.equal(
    EXHAUSTED_COPY.continueLimit('5000000', 'abcd…ef01'),
    'Continue limit reached: 5.00 USDC for new channels with abcd…ef01.',
  );
  assert.equal(
    EXHAUSTED_COPY.askReplacement('abcd…ef01', '1000000'),
    'Ask me is on. A new channel with abcd…ef01 for 1 USDC is needed to continue.',
  );
  assert.equal(
    EXHAUSTED_COPY.openChannel('abcd…ef01', '250000'),
    'Open a channel with abcd…ef01 for 0.25 USDC?',
  );
  assert.equal(
    EXHAUSTED_COPY.stopChannel,
    'Stopped: only your current channel is used. When it runs out, requests stop instead of opening a new channel.',
  );
  const { ASK: ask, STOP: stop, LIMIT: limit } = EXHAUSTED_VIEW;
  for (const [reason, settings, view] of [
    [CHAT_FAILURE.CHANNEL_ASK, ASK, ask],
    [CHAT_FAILURE.CHANNEL_STOP, STOP, stop],
    [CHAT_FAILURE.CONTINUE_LIMIT, CONTINUE, limit],
    [CHAT_FAILURE.CONTINUE_LIMIT, ASK, ask],
    [CHAT_FAILURE.CONTINUE_LIMIT, STOP, stop],
    [CHAT_FAILURE.CHANNEL_ASK, STOP, stop],
    [CHAT_FAILURE.CHANNEL_STOP, ASK, ask],
    [CHAT_FAILURE.CHANNEL_STOP, CONTINUE, ask],
    [CHAT_FAILURE.CHANNEL_ASK, undefined, ask],
    [CHAT_FAILURE.CHANNEL_STOP, undefined, stop],
    [CHAT_FAILURE.CONTINUE_LIMIT, undefined, limit],
    [CHAT_FAILURE.DECLINED, ASK, undefined],
    [undefined, ASK, undefined],
  ] as const)
    assert.equal(exhaustedView(reason, settings), view, String(reason));
});

void test('the exhausted-channel turns have no response details to open', () => {
  for (const failureReason of [
    CHAT_FAILURE.CHANNEL_ASK,
    CHAT_FAILURE.CHANNEL_STOP,
    CHAT_FAILURE.CONTINUE_LIMIT,
  ])
    assert.equal(responseDetailsAvailable({ failureReason }), false);
});
