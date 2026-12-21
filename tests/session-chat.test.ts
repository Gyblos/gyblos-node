// Reusable-session accounting is approved usage, never a fabricated on-chain settlement.
import assert from 'node:assert/strict';
import { test } from 'node:test';

import { chatTurn } from '@gyblos/buyer/chat-cli-turn';
import { paidChatMode } from '@gyblos/buyer/chat-owned';
import {
  BUYER_EXECUTION_FIELD,
  CHAT_TURN_STATUSES,
  PAID_BUYER,
} from '@gyblos/buyer/constants';
import { DEVNET_USDC, MAINNET_USDC } from '@gyblos/config/network';
import { chatSession } from '@gyblos/node-app/buyer-chat-cli';
import { PAID_VERDICTS, SESSION_VERDICTS } from '@gyblos/node/constants';
import { OFFER_PRICING_KINDS } from '@gyblos/protocol/constants';

const OTHER_MINT = 'So11111111111111111111111111111111111111112';

void test('chat accepts verified session approval as a complete answer without claiming settlement', async () => {
  const payment = {
    verdict: SESSION_VERDICTS.APPROVED,
    chargedAtomic: null,
    refundedAtomic: null,
    session: {
      approvedAtomic: '40',
      cumulativeAtomic: '80',
      depositAtomic: '1000',
    },
  };
  const body = {
    choices: [{ delta: {}, finish_reason: 'stop' }],
    usage: { prompt_tokens: 2, completion_tokens: 3 },
    [BUYER_EXECUTION_FIELD]: OFFER_PRICING_KINDS.PAID,
    [PAID_BUYER.paymentField]: payment,
  };
  const response = new Response(
    `data: ${JSON.stringify({ choices: [{ delta: { content: 'ok!' }, finish_reason: null }] })}\n\ndata: ${JSON.stringify(body)}\n\ndata: [DONE]\n\n`,
    { headers: { 'content-type': 'text/event-stream' } },
  );
  const result = await chatTurn(
    {
      model: 'synthetic',
      maxTokens: 10,
      prompt: 'synthetic',
      automatic: true,
      write() {},
    },
    async () => response,
  );
  assert.equal(result.status, 'complete');
  assert.deepEqual(result.payment?.session, payment.session);
  assert.equal(result.payment?.charged, null);
});
void test('chat displays approved totals and permits the next question within the session', async () => {
  let questions = 0;
  let output = '';
  await chatSession({
    model: 'synthetic',
    maxTokens: 10,
    maxAtomic: '200',
    automatic: true,
    usdc: true,
    session: {
      depositAtomic: '1000',
      lifetimeMs: 3600000,
      withdrawDelaySeconds: 900,
    },
    request: async () => assert.fail('synthetic turn supplied'),
    read: async () => (++questions <= 2 ? 'synthetic' : '/exit'),
    write: (text) => {
      output += text;
    },
    turn: async () => ({
      status: CHAT_TURN_STATUSES.COMPLETE,
      text: 'synthetic confirmed answer',
      payment: {
        verdict: SESSION_VERDICTS.APPROVED,
        charged: null,
        refunded: null,
        session: {
          approvedAtomic: '40',
          cumulativeAtomic: String(questions * 40),
          depositAtomic: '1000',
        },
      },
    }),
  });
  assert.equal(questions, 3);
  assert.match(output, /^Session deposit limit: 0\.001 USDC$/m);
  assert.match(output, /^Maximum per question: 0\.0002 USDC$/m);
  assert.match(
    output,
    /^Approved this question: 0\.00004 USDC; cumulative: 0\.00008 of 0\.001 USDC; settlement pending\.$/m,
  );
  assert.doesNotMatch(output, /atomic units/);
  assert.doesNotMatch(
    output,
    /Maximum deposit: 200.*per request|Payment: settled/,
  );
});

for (const confirmed of [false, true]) {
  void test(`chat explicit close ${confirmed ? 'reports independent settlement' : 'retains pending channel'} without a prompt`, async () => {
    let output = '';
    let closes = 0;
    await chatSession({
      model: 'synthetic',
      maxTokens: 10,
      maxAtomic: '200',
      automatic: true,
      usdc: true,
      session: {
        depositAtomic: '1000',
        lifetimeMs: 3600000,
        withdrawDelaySeconds: 900,
        settle: async () => {
          closes++;
          return confirmed
            ? {
                channelId: '11111111111111111111111111111111',
                chargedAtomic: '80',
                refundedAtomic: '920',
                transaction: 'synthetic-confirmation',
              }
            : undefined;
        },
      },
      request: async () => assert.fail('close never sends a prompt'),
      read: async () => '/settle',
      write: (text) => {
        output += text;
      },
    });
    assert.equal(closes, 1);
    assert.match(
      output,
      confirmed
        ? /^Configured RPC reports finalized charge 0\.00008 USDC; refunded 0\.00092 USDC\.$/m
        : /pending; the original channel is retained/,
    );
  });
}

void test('chat shows an unconfirmed reported charge in USDC, or unknown when the seller gave none', async () => {
  const charges = ['8', null];
  let output = '';
  await chatSession({
    model: 'synthetic',
    maxTokens: 10,
    maxAtomic: '200',
    automatic: true,
    usdc: true,
    request: async () => assert.fail('synthetic turn supplied'),
    read: async () => (charges.length ? 'synthetic' : '/exit'),
    write: (text) => {
      output += text;
    },
    turn: async () => ({
      status: CHAT_TURN_STATUSES.COMPLETE,
      text: 'synthetic answer',
      payment: {
        verdict: PAID_VERDICTS.PENDING,
        charged: charges.shift() ?? null,
        refunded: null,
      },
    }),
  });
  assert.match(
    output,
    /^Payment: pending; reported charge: 0\.000008 USDC \(not confirmed\)$/m,
  );
  assert.match(
    output,
    /^Payment: pending; reported charge: unknown \(not confirmed\)$/m,
  );
});

void test('chat shows atomic units when the payment asset is not a known USDC mint', async () => {
  let questions = 0;
  let output = '';
  await chatSession({
    model: 'synthetic',
    maxTokens: 10,
    maxAtomic: '200',
    automatic: true,
    usdc: false,
    session: {
      depositAtomic: '1000',
      lifetimeMs: 3600000,
      withdrawDelaySeconds: 900,
    },
    request: async () => assert.fail('synthetic turn supplied'),
    read: async () => (++questions <= 1 ? 'synthetic' : '/exit'),
    write: (text) => {
      output += text;
    },
    turn: async () => ({
      status: CHAT_TURN_STATUSES.COMPLETE,
      text: 'synthetic answer',
      payment: {
        verdict: SESSION_VERDICTS.APPROVED,
        charged: null,
        refunded: null,
        session: {
          approvedAtomic: '40',
          cumulativeAtomic: '40',
          depositAtomic: '1000',
        },
      },
    }),
  });
  assert.match(output, /^Session deposit limit: 1000 atomic units$/m);
  assert.match(output, /^Maximum per question: 200 atomic units$/m);
  assert.match(
    output,
    /^Approved this question: 40 atomic units; cumulative: 40 of 1000 atomic units; settlement pending\.$/m,
  );
  assert.doesNotMatch(output, /USDC/);
});

void test('a paid chat labels amounts USDC only for the known devnet and mainnet USDC mints', () => {
  assert.equal(paidChatMode(DEVNET_USDC).usdc, true);
  assert.equal(paidChatMode(MAINNET_USDC).usdc, true);
  assert.equal(paidChatMode(OTHER_MINT).usdc, false);
});

void test('chat reports an unverified settlement when settle rejects, and keeps the channel', async () => {
  let output = '';
  await chatSession({
    model: 'synthetic',
    maxTokens: 10,
    maxAtomic: '200',
    automatic: true,
    usdc: true,
    session: {
      depositAtomic: '1000',
      lifetimeMs: 3600000,
      withdrawDelaySeconds: 900,
      settle: async () => {
        throw new Error('synthetic settlement failure');
      },
    },
    request: async () => assert.fail('close never sends a prompt'),
    read: async () => '/settle',
    write: (text) => {
      output += text;
    },
  });
  assert.match(
    output,
    /^Settlement could not be verified; the original channel is retained\.$/m,
  );
  assert.doesNotMatch(output, /finalized charge|synthetic settlement failure/);
});
