import assert from 'node:assert/strict';
import test from 'node:test';
import { setImmediate, setTimeout } from 'node:timers/promises';

import { DEVNET } from '@gyblos/config/network';
import { ChatController } from '@gyblos/desktop/chat-controller';
import { submitTurn, type SendContext } from '@gyblos/desktop/chat-send';
import { MESSAGE_STATE } from '@gyblos/desktop/chat-state';
import type { BuyerFunding } from '@gyblos/desktop/funding-model';
import { pendingPayment } from '@gyblos/desktop/pending-payment';
import { createRunQueue } from '@gyblos/desktop/run-queue';
import { emptyX402, X402_ACTION } from '@gyblos/desktop/x402-model';
import { SESSION_CODES } from '@gyblos/protocol/payment-session';

import { batchDeferred } from './support/batch-deferred';
import { policy as base } from './support/desktop-paid-chat';

const policy = { ...base, depositAtomic: '1000000', lifetimeMs: 3600000 };
const model = {
  id: 'offer',
  offerId: 'offer',
  name: policy.model,
  free: false,
  input: 1,
  output: 2,
  prices: { inputAtomicPerMtok: '1', outputAtomicPerMtok: '2' },
};
const funded: BuyerFunding = {
  network: DEVNET,
  payer: policy.payer,
  balanceAtomic: '2000000',
  channelRemainingAtomic: null,
  faucetAvailable: false,
};

function cast<T>(value: unknown): T {
  return value as T;
}

function composer(
  observe: () => Promise<BuyerFunding | null>,
  { busy = false, ready = true } = {},
) {
  const chat = new ChatController('chat');
  chat.setDraft('the question');
  const sent: Record<string, unknown>[] = [];
  const stops: string[] = [];
  const answered = batchDeferred<void>();
  const x402 = cast<NonNullable<SendContext['x402']>>({
    busy,
    state: { policy, summary: emptyX402() },
    run: async (input: Record<string, unknown>, _delta: unknown) => {
      sent.push(input);
      await answered.promise;
      return { reply: { text: 'the answer', metrics: undefined } };
    },
    stop: async (id: string) => void stops.push(id),
  });
  const session = () => chat.getSnapshot().sessions[0]!;
  const none = () => {};
  const context = (): SendContext =>
    cast<SendContext>({
      chat,
      session: session(),
      x402,
      model,
      composerModel: model,
      freeOnly: false,
      x402Ready: ready,
      pinnedPaid: true,
      canSend: !session().paymentRun,
      busy: !!session().paymentRun,
      confirmedPolicy: policy.policyId,
      observe,
      chosenTools: [],
      allowedTools: [],
      captureComposer: none,
      discardTransition: none,
      followLatest: none,
      focusComposer: none,
    });
  return { chat, sent, stops, answered, session, context };
}

void test('Enter shows the question at once and sends it alone, once, when the channel check ends', async () => {
  const checked = batchDeferred<BuyerFunding | null>();
  const app = composer(() => checked.promise);
  const enter = submitTurn(app.context(), false);
  void submitTurn(app.context(), false);
  assert.equal(app.session().messages[0]?.text, 'the question');
  assert.equal(app.session().messages[1]?.state, MESSAGE_STATE.PENDING);
  assert.equal(app.session().draft, '');
  assert.equal(app.sent.length, 0);
  checked.resolve(funded);
  await setImmediate();
  assert.equal(app.sent.length, 1);
  assert.deepEqual(app.sent[0], {
    action: X402_ACTION.SEND,
    id: app.session().paymentRun?.id,
    prompt: 'the question',
    offerId: 'offer',
    policyId: policy.policyId,
    shownPrices: model.prices,
  });
  app.answered.resolve();
  await enter;
  await setImmediate();
  assert.equal(app.session().messages[1]?.text, 'the answer');
  assert.equal(app.sent.length, 1);
});

void test('a check that cannot be read at first is read again and the question still leaves by itself', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  let reads = 0;
  const app = composer(async () => (++reads < 3 ? null : funded));
  void submitTurn(app.context(), false);
  for (let turn = 0; turn < 8 && !app.sent.length; turn++) {
    await setImmediate();
    t.mock.timers.tick(10_000);
  }
  assert.equal(reads, 3);
  assert.equal(app.sent.length, 1);
  assert.equal(app.session().messages.length, 2);
});

for (const [name, funding, reason] of [
  ['cannot be read', null, SESSION_CODES.STATUS_UNKNOWN],
  [
    'finds a closed channel',
    { ...funded, channelBlocker: SESSION_CODES.CLOSED },
    SESSION_CODES.CLOSED,
  ],
] as const)
  void test(`a check that ${name} ends the question as not sent and gives the text back`, async (t) => {
    t.mock.timers.enable({ apis: ['setTimeout'] });
    const app = composer(async () => funding);
    void submitTurn(app.context(), false);
    for (let turn = 0; turn < 12; turn++) {
      await setImmediate();
      t.mock.timers.tick(20_000);
    }
    assert.equal(app.sent.length, 0);
    assert.equal(app.session().messages[1]?.state, MESSAGE_STATE.FAILED);
    assert.equal(app.session().messages[1]?.failureReason, reason);
    assert.equal(app.session().draft, 'the question');
  });

void test('Stop during the check ends the question as not sent, and it never leaves later', async () => {
  const checked = batchDeferred<BuyerFunding | null>();
  const app = composer(() => checked.promise);
  void submitTurn(app.context(), false);
  const { id } = app.session().paymentRun!;
  app.chat.stopBuyer(app.session().id, id);
  await setImmediate();
  assert.equal(app.session().messages[1]?.failureReason, 'not-sent');
  checked.resolve(funded);
  await setTimeout(20);
  assert.equal(app.sent.length, 0);
  assert.equal(app.session().draft, 'the question');
});

void test('questions that wait for the buyer leave one at a time, and a stopped one never leaves', async () => {
  const queue = createRunQueue();
  queue.enter();
  const chat = new ChatController('chat');
  const ask = () => {
    chat.newChat(crypto.randomUUID(), 'the question');
    const id = crypto.randomUUID();
    const conversation = chat.startPayment('the question', model, id)!;
    const sent = queue.next(pendingPayment(chat, conversation, id));
    return { sent, stop: () => chat.stopBuyer(conversation, id) };
  };
  const [first, stopped, last] = [ask(), ask(), ask()];
  let lastSent = false;
  void last.sent.then((value) => (lastSent = value));
  stopped.stop();
  assert.equal(await stopped.sent, false);
  queue.leave();
  assert.equal(await first.sent, true);
  await setImmediate();
  assert.equal(lastSent, false);
  queue.leave();
  assert.equal(await last.sent, true);
});
