import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';

import { DEVNET } from '@gyblos/config';
import { CHAT_FAILURE } from '@gyblos/desktop/constants';
import { pinnedFundingNotice } from '@gyblos/desktop/funding-model';
import {
  limitTurnFunding,
  replacementWalletShort,
} from '@gyblos/desktop/when-exhausted';
import { X402Budget } from '@gyblos/desktop/x402-budget';
import { createX402Handlers } from '@gyblos/desktop/x402-handlers';
import { parseX402Result, X402_ACTION } from '@gyblos/desktop/x402-model';
import { desktopOpening } from '@gyblos/node/desktop-opening';
import { BUYER_API } from '@gyblos/protocol/buyer-api';
import { SESSION_CODES } from '@gyblos/protocol/payment-session';

import { devnetClient } from './support/desktop-network';
import {
  budget,
  policy as paidPolicy,
  reply,
  token,
} from './support/desktop-paid-chat';
import {
  ASK,
  CONTINUE,
  singleChannel,
  STOP,
} from './support/desktop-when-exhausted';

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
  const manual = { ...policy, automaticChannels: false };
  assert.ok(pinnedFundingNotice(replacement, manual, undefined, ASK));
  assert.ok(pinnedFundingNotice(replacement, manual, undefined, STOP));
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

void test('a continue-limit refusal the wallet cannot cover is shown as a short wallet', () => {
  const funding = {
    network: DEVNET,
    payer: '11111111111111111111111111111111',
    balanceAtomic: '900000',
    faucetAvailable: false,
    channelRemainingAtomic: '100000',
  } as const;
  assert.equal(replacementWalletShort(funding, '1000000'), false);
  assert.equal(
    replacementWalletShort({ ...funding, balanceAtomic: '899999' }, '1000000'),
    true,
  );
  assert.equal(
    replacementWalletShort(
      { ...funding, channelRemainingAtomic: null },
      '1000000',
    ),
    true,
  );
  assert.equal(
    replacementWalletShort({ ...funding, balanceAtomic: null }, '1000000'),
    false,
  );
  assert.equal(replacementWalletShort(null, '1000000'), false);
});

void test('the continue-limit wallet check reads funding for the turn offer, so its channel refund counts', () => {
  const payer = '11111111111111111111111111111111';
  assert.deepEqual(limitTurnFunding({ offerId: 'turn-offer' }, { payer }), [
    payer,
    'turn-offer',
    true,
  ]);
  assert.deepEqual(limitTurnFunding({}, { payer }), [payer, undefined, true]);
  assert.deepEqual(limitTurnFunding({ offerId: 'turn-offer' }, null), [
    undefined,
    'turn-offer',
    false,
  ]);
});
