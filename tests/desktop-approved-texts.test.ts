import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { test } from 'node:test';
import { setTimeout } from 'node:timers/promises';

import { WELCOME_NODES } from '@gyblos/config/desktop-login';
import { MAINNET, MAINNET_USDC, SOLANA_NETWORKS } from '@gyblos/config/network';
import { desktopBuyerFailure } from '@gyblos/desktop/buyer-error';
import { ChatController } from '@gyblos/desktop/chat-controller';
import { CHAT_FAILURE } from '@gyblos/desktop/constants';
import { FailedTurn } from '@gyblos/desktop/failed-turn';
import { X402Client } from '@gyblos/desktop/x402-client';
import { createX402Handlers } from '@gyblos/desktop/x402-handlers';
import {
  emptyX402,
  X402_ACTION,
  type X402Result,
} from '@gyblos/desktop/x402-model';
import { BUYER_API, type BuyerApiPolicy } from '@gyblos/protocol/buyer-api';
import { FREE_EXECUTION_CODES } from '@gyblos/protocol/constants';
import { SESSION_CODES } from '@gyblos/protocol/payment-session';

import { renderedText } from './support/desktop-markup';
import { devnetClient } from './support/desktop-network';
import { policy as base, budget } from './support/desktop-paid-chat';

type Policy = BuyerApiPolicy;
const policy: Policy = {
  ...base,
  depositAtomic: '10000',
  lifetimeMs: 3_600_000,
};
type Message = Parameters<typeof FailedTurn>[0]['message'];

const nothing = () => {};

function turn(
  { failureReason, error }: Partial<X402Result>,
  { text = '', free = false, stop = false } = {},
) {
  const chat = new ChatController('chat');
  assert.ok(chat.startPayment('q', { id: 'm', name: 'm', free }, 'cut'));
  if (text) chat.appendBuyer('chat', 'cut', text);
  if (stop) chat.stopBuyer('chat', 'cut');
  chat.failPayment('chat', 'cut', error ?? 'failed', failureReason);
  return chat.getSnapshot().sessions[0]!.messages.at(-1)!;
}
const shown = (message: Message) =>
  renderedText(FailedTurn, {
    message,
    separateDraft: false,
    onConnections: nothing,
    onSellers: nothing,
    onEdit: nothing,
    onSettings: nothing,
  });

async function refused(
  current: Policy,
  input: Record<string, unknown>,
  prepare?: (client: X402Client) => void,
) {
  const ledger = budget();
  const client = devnetClient(ledger);
  client.policy = () => current;
  client.send = async () => assert.fail('sent');
  prepare?.(client);
  const frame = {};
  const handle = createX402Handlers(
    client,
    ledger,
    { contents: frame, mainFrame: () => frame, destroyed: () => false },
    async () => {},
  );
  return handle({ sender: frame, senderFrame: frame }, [
    { action: X402_ACTION.SEND, id: randomUUID(), prompt: 'q', ...input },
  ]);
}

const CHOOSE_AGAIN = [
  'Your model choice needs to be confirmed again. Your question was not sent or charged. Choose the model again, then send it.',
  'Choose model',
];

void test('a choice made for other buyer settings asks to choose the model again', async () => {
  const old = randomUUID();
  for (const input of [
    { auto: true, model: 'm', policyId: old },
    { freeOnly: true, policyId: old },
    {},
  ]) {
    const result = await refused(policy, input);
    assert.deepEqual(shown(turn(result)), CHOOSE_AGAIN);
    assert.deepEqual(shown(turn(result, { free: true })), CHOOSE_AGAIN);
  }
});

void test('a model the buyer has no route for cannot be used right now', async () => {
  const result = await refused(policy, {
    auto: true,
    model: 'missing',
    policyId: policy.policyId,
  });
  assert.deepEqual(shown(turn(result)), [
    "This model can't be used right now. Your question was not sent or charged. Choose another model, then send it.",
    'Choose model',
  ]);
});

const TOKEN = 'synthetic-local-buyer-token';
const ENDPOINT = 'http://127.0.0.1:8090/v1/chat/completions';
const WELCOME = WELCOME_NODES[0];
const seller = {
  owner: '11111111111111111111111111111111',
  nodeId: WELCOME.node,
  modelId: policy.model,
  variant: null,
  quantization: null,
  contextTokens: 2048,
  inputAtomicPerMtok: '20',
  outputAtomicPerMtok: '80',
  expiresAt: Date.now() + 600_000,
};
async function sendWith({
  current = policy,
  summary = {},
  respond = () => assert.fail('no request expected'),
  welcome = false,
  stopped = false,
  lookupMs = 0,
  nodeId = WELCOME.node,
  granted = true,
}: {
  current?: Policy;
  summary?: Partial<ReturnType<typeof emptyX402>>;
  respond?: (path: string) => Response | Promise<Response>;
  welcome?: boolean;
  stopped?: boolean;
  lookupMs?: number;
  nodeId?: string;
  granted?: boolean;
}) {
  const ledger = budget();
  const read = ledger.summary.bind(ledger);
  ledger.summary = async () => ({ ...(await read()), ...summary });
  const headers = {
    [BUYER_API.PAID_PREPARATION_HEADER]: BUYER_API.PAID_PREPARATION_PATH,
  };
  const client = new X402Client(
    ledger,
    async (url, options) =>
      options?.method === 'POST'
        ? respond(new URL(String(url)).pathname)
        : Response.json(current, { headers }),
    current.network === MAINNET
      ? SOLANA_NETWORKS.MAINNET
      : SOLANA_NETWORKS.DEVNET,
    undefined,
    { mode: async () => welcome, granted: () => granted },
  );
  await client.connect(ENDPOINT, TOKEN, true);
  const frame = {};
  const handle = createX402Handlers(
    client,
    ledger,
    { contents: frame, mainFrame: () => frame, destroyed: () => false },
    async () => {},
    undefined,
    undefined,
    undefined,
    async () => {
      if (lookupMs) await setTimeout(lookupMs);
      return { ...seller, modelId: current.model, nodeId };
    },
  );
  const id = randomUUID();
  const sending = handle({ sender: frame, senderFrame: frame }, [
    {
      action: X402_ACTION.SEND,
      id,
      prompt: 'q',
      offerId: 'offer',
      policyId: current.policyId,
      shownPrices: { inputAtomicPerMtok: '20', outputAtomicPerMtok: '80' },
    },
  ]);
  if (stopped)
    void setTimeout(20).then(() => {
      client.stop(id);
      client.stop(randomUUID());
    });
  const result = await sending;
  await client.close();
  return result;
}

void test('an earlier payment still being checked sends the person to Billing', async () => {
  assert.deepEqual(
    shown(turn(await sendWith({ summary: { blocked: true } }))),
    [
      'An earlier payment is still being checked. Your question was not sent or charged. Review that payment in Billing, then send your question.',
      'Review in Billing',
    ],
  );
});

void test('records that cannot be read are not called a payment being checked', async () => {
  const result = await sendWith({
    summary: { blocked: true, available: false },
  });
  assert.doesNotMatch(shown(turn(result)).join(' '), /still being checked/);
});

void test('a paid seller with paid models off says so', async () => {
  const off = { ...policy, maxAtomic: '0' };
  assert.deepEqual(shown(turn(await sendWith({ current: off }))), [
    'Paid models are off. Your question was not sent or charged. Turn on "Use paid models" in Billing or choose a free model, then send it.',
    'Open Billing',
    'Choose model',
  ]);
  const on = { ...off, paidAuto: true as const };
  assert.doesNotMatch(
    shown(turn(await sendWith({ current: on }))).join(' '),
    /Paid models are off/,
  );
});

void test('a question the local buyer could not prepare asks for a restart', async () => {
  const expected = [
    "The app couldn't prepare your question. Your question was not sent or charged. Restart the app, then send it again.",
  ];
  for (const respond of [
    () => new Response(null, { status: 412 }),
    () => Promise.reject(new Error('socket closed')),
  ]) {
    const paths: string[] = [];
    const result = await sendWith({
      respond: (path) => {
        paths.push(path);
        return respond();
      },
    });
    assert.deepEqual(paths, [BUYER_API.PAID_PREPARATION_PATH]);
    assert.deepEqual(shown(turn(result)), expected);
  }
});

for (const lookupMs of [0, 60])
  void test(`Stop while the app ${lookupMs ? 'looks up the seller' : 'waits for the local buyer'} says that the question was not sent, also when another one is stopped next`, async () => {
    const paths: string[] = [];
    const result = await sendWith({
      stopped: true,
      lookupMs,
      respond: async (path) => {
        paths.push(path);
        await setTimeout(60);
        return new Response(null, { status: 204 });
      },
    });
    assert.deepEqual(paths, lookupMs ? [] : [BUYER_API.PAID_PREPARATION_PATH]);
    assert.equal(result.failureReason, CHAT_FAILURE.NOT_SENT);
  });

const mainnet: Policy = {
  ...policy,
  network: MAINNET,
  mint: MAINNET_USDC,
  model: WELCOME.id,
};
const NO_ANSWER = [
  'No answer arrived. Your welcome credit covered this question, so nothing was charged to your wallet.',
  'Edit question',
  'Choose another seller',
];
const CUT = [
  'This answer was cut off. Your welcome credit covered it, so nothing was charged to your wallet.',
  'Edit question',
  'Choose another seller',
];
const failed = (code: string, neverSent = false) =>
  Response.json(
    { error: { code, [BUYER_API.NEVER_SENT_FIELD]: neverSent } },
    { status: 502 },
  );

void test('a question covered by the welcome credit never says the charge is unknown', async () => {
  for (const respond of [
    () => Promise.reject(new Error('socket closed')),
    () => failed(FREE_EXECUTION_CODES.TIMEOUT),
    () => failed(FREE_EXECUTION_CODES.LIMIT),
  ]) {
    const result = await sendWith({ current: mainnet, welcome: true, respond });
    assert.equal(result.failureReason, CHAT_FAILURE.WELCOME_CREDIT);
    assert.deepEqual(shown(turn(result)), NO_ANSWER);
    assert.deepEqual(shown(turn(result, { text: 'half an' })), CUT);
  }
});

void test('a covered question that was never sent keeps its own reason', async () => {
  const result = await sendWith({
    current: mainnet,
    welcome: true,
    respond: () => failed(FREE_EXECUTION_CODES.BUSY, true),
  });
  assert.notEqual(result.failureReason, CHAT_FAILURE.WELCOME_CREDIT);
  assert.match(shown(turn(result))[0]!, /was not sent/);
});

void test('a question the welcome credit does not cover never names the credit', async () => {
  for (const choice of [
    { current: { ...mainnet, model: policy.model } },
    { current: mainnet, nodeId: 'a'.repeat(64) },
    { current: mainnet, granted: false },
    { current: mainnet, granted: false, stopped: true },
  ]) {
    const result = await sendWith({
      ...choice,
      welcome: true,
      respond: () => failed(FREE_EXECUTION_CODES.TIMEOUT),
    });
    assert.notEqual(result.failureReason, CHAT_FAILURE.WELCOME_CREDIT);
    for (const text of ['', 'half an'])
      assert.doesNotMatch(shown(turn(result, { text })).join(' '), /credit/);
  }
});

void test('stopping a covered question says the credit covered it', async () => {
  const result = await sendWith({
    current: mainnet,
    welcome: true,
    stopped: true,
    respond: () =>
      new Promise(
        (_resolve, reject) =>
          void setTimeout(60).then(() => reject(new Error('aborted'))),
      ),
  });
  assert.deepEqual(shown(turn(result, { stop: true })), NO_ANSWER);
  assert.deepEqual(shown(turn(result, { stop: true, text: 'half an' })), CUT);
});

void test('without the credit a paid question with no answer stays unknown', () => {
  const error = desktopBuyerFailure(
    { code: SESSION_CODES.UNAVAILABLE },
    policy,
  );
  assert.match(
    shown(turn({ error: error.message }))[0]!,
    /We don't know yet if it was charged/,
  );
});

const charged = (amount: string): Message => ({
  ...turn({}),
  metrics: {
    inputTokens: null,
    outputTokens: null,
    firstTokenMs: null,
    generationMs: null,
    responseMs: null,
    cost: { amount, unit: 'USDC', kind: 'recorded' },
  },
});

void test('a question with no answer and a recorded charge shows that charge', () => {
  assert.deepEqual(shown(charged('0.00001')), [
    'No answer arrived, but you were charged 0.00001 USDC.',
    'Edit question',
  ]);
  assert.doesNotMatch(
    shown(charged('0')).join(' '),
    /you were charged|know yet/,
  );
});
