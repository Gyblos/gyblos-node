import assert from 'node:assert/strict';
import test from 'node:test';
import { setImmediate, setTimeout } from 'node:timers/promises';

import { DEVNET } from '@gyblos/config/network';
import { ChatController } from '@gyblos/desktop/chat-controller';
import { submitTurn, type SendContext } from '@gyblos/desktop/chat-send';
import { MESSAGE_STATE } from '@gyblos/desktop/chat-state';
import type { BuyerFunding } from '@gyblos/desktop/funding-model';
import {
  pendingPayment,
  type PendingPayment,
} from '@gyblos/desktop/pending-payment';
import type { QuestionPhase } from '@gyblos/desktop/question-phase';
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
  const answered = batchDeferred<void>();
  const queue = createRunQueue();
  if (busy) queue.enter();
  const x402 = cast<NonNullable<SendContext['x402']>>({
    busy,
    state: { policy, summary: emptyX402() },
    run: async (
      input: Record<string, unknown>,
      _delta: unknown,
      pending: PendingPayment,
    ) => {
      if (!(await queue.next(pending))) return undefined;
      sent.push(input);
      await answered.promise;
      queue.leave();
      return { reply: { text: 'the answer', metrics: undefined } };
    },
  });
  const session = () => chat.getSnapshot().sessions[0]!;
  const none = () => {};
  let reviews = 0;
  let refreshes = 0;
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
      onReviewX402: () => reviews++,
      canSend: !session().paymentRun,
      busy: !!session().paymentRun,
      confirmedPolicy: policy.policyId,
      observe,
      refreshFunding: () => refreshes++,
      chosenTools: [],
      allowedTools: [],
      captureComposer: none,
      discardTransition: none,
      followLatest: none,
      focusComposer: none,
    });
  return {
    chat,
    sent,
    answered,
    session,
    context,
    queue,
    reviews: () => reviews,
    refreshes: () => refreshes,
  };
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

void test('Enter while the same seller still answers another question waits for it and then leaves by itself, and a budget that needs a review still asks for it', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  let answering = true;
  const waiting = composer(
    async () => ({
      ...funded,
      ...(answering && { channelBlocker: SESSION_CODES.STATUS_UNKNOWN }),
    }),
    { busy: true },
  );
  void submitTurn(waiting.context(), false);
  for (let turn = 0; turn < 12; turn++) {
    await setImmediate();
    t.mock.timers.tick(20_000);
  }
  assert.equal(waiting.session().draft, '');
  assert.equal(waiting.session().messages[1]?.state, MESSAGE_STATE.PENDING);
  assert.equal(waiting.sent.length, 0);
  answering = false;
  waiting.queue.leave();
  await setImmediate();
  assert.equal(waiting.sent.length, 1);
  assert.equal(waiting.reviews(), 0);

  const review = composer(async () => funded, { busy: true, ready: false });
  void submitTurn(review.context(), false);
  await setImmediate();
  assert.equal(review.reviews(), 1);
  assert.equal(review.sent.length, 0);
  assert.equal(review.session().draft, 'the question');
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
    assert.equal(app.refreshes(), 1);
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

void test('an action that ends during a channel check does not leave the app busy when the check refuses', async () => {
  const busy: boolean[] = [];
  const queue = createRunQueue((value) => busy.push(value));
  const checked = batchDeferred<boolean>();
  const asked = queue.next({
    live: () => true,
    stopped: new Promise(() => {}),
    check: () => checked.promise,
  });
  await setImmediate();
  queue.enter();
  queue.leave();
  checked.resolve(false);
  assert.equal(await asked, false);
  assert.equal(busy.at(-1), false);
});

void test('the question phase starts with the check of a question and lasts until no question is left', async () => {
  const phases: QuestionPhase[] = [];
  const queue = createRunQueue(undefined, (phase) => phases.push(phase));
  const checked = batchDeferred<boolean>();
  const live = { live: () => true, stopped: new Promise<void>(() => {}) };
  const refused = queue.next({ ...live, check: () => checked.promise });
  assert.deepEqual(phases.splice(0), ['sending']);
  checked.resolve(false);
  assert.equal(await refused, false);
  assert.deepEqual(phases.splice(0), ['none']);
  assert.equal(await queue.next(live), true);
  const stop = batchDeferred<void>();
  let stopped = false;
  const second = queue.next(live);
  const third = queue.next({ live: () => !stopped, stopped: stop.promise });
  queue.answering();
  stopped = true;
  stop.resolve();
  assert.equal(await third, false);
  assert.deepEqual(phases.splice(0), ['sending', 'answering']);
  queue.leave();
  assert.equal(await second, true);
  assert.ok(phases.splice(0).every((phase) => phase === 'sending'));
  queue.leave();
  assert.deepEqual(phases, ['none']);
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
