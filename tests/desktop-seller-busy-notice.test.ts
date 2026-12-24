import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import test from 'node:test';
import { setTimeout } from 'node:timers/promises';

import { chatErrorReason } from '@gyblos/buyer/chat-error-reason';
import { startFreeBuyerHttp } from '@gyblos/buyer/free-http';
import { told } from '@gyblos/buyer/model-routes';
import { sellerBusyNotice } from '@gyblos/buyer/seller-busy-notice';
import { freeAttemptSending } from '@gyblos/buyer/session-startup-ports';
import { DEVNET, DEVNET_USDC } from '@gyblos/config';
import { ChatController } from '@gyblos/desktop/chat-controller';
import { waitingText } from '@gyblos/desktop/paid-turn';
import { pendingPayment } from '@gyblos/desktop/pending-payment';
import { X402Budget } from '@gyblos/desktop/x402-budget';
import { parseX402Progress } from '@gyblos/desktop/x402-model';
import { UnsentSellerBusyError } from '@gyblos/node/buyer-routing';
import {
  BUYER_API,
  BUYER_SIDECAR,
  parseSellerWait,
} from '@gyblos/protocol/buyer-api';
import {
  ENGINE_DONE_REASONS,
  MODEL_IDS,
  OFFER_PRICING_KINDS,
} from '@gyblos/protocol/constants';
import { PAID_EXECUTION_CODES } from '@gyblos/protocol/paid/constants';

import { routingQueueFixture } from './support/buyer-routing-queue';
import { devnetClient } from './support/desktop-network';
import { reply } from './support/desktop-paid-chat';

const token = 'synthetic-owner-token';
const BUSY = 'The seller is busy with other requests.';
const WAITING = 'Waiting for response';
const selection = {
  modelId: MODEL_IDS.QWEN3_0_6B,
  variant: null,
  quantization: null,
};

async function app(
  t: test.TestContext,
  paid: boolean,
  refusals: ('busy' | 'unreached')[],
  answerMs = 0,
) {
  const router = await routingQueueFixture(7000);
  const worker = new EventEmitter();
  const host = await startFreeBuyerHttp(
    async (_input, signal, _delta, model) => {
      await router.router.execute(
        {
          ...router.ports,
          ...told(model),
          paid: async (winner) => {
            const sent = freeAttemptSending(model);
            const refusal = refusals.shift();
            if (refusal)
              throw new UnsentSellerBusyError(
                winner.nodeId,
                true,
                refusal === 'unreached',
              );
            sent();
            await setTimeout(answerMs, undefined, { signal });
            return 'answer';
          },
        },
        signal,
      );
      return {
        text: 'Answer',
        usage: { inputTokens: 1, outputTokens: 2 },
        finishReason: ENGINE_DONE_REASONS.STOP,
        ...(paid
          ? {
              execution: OFFER_PRICING_KINDS.PAID,
              payment: reply()[BUYER_API.PAYMENT_FIELD],
            }
          : { execution: OFFER_PRICING_KINDS.FREE }),
      };
    },
    { selection, maxTokens: 10, sellerChoice: true, paidAuto: true },
    {
      port: 0,
      token,
      onSellerWait: (id, busy) =>
        worker.emit('message', { kind: BUYER_SIDECAR.SELLER_WAIT, id, busy }),
      desktopPolicy: {
        network: DEVNET,
        mint: DEVNET_USDC,
        payer: '11111111111111111111111111111111',
        maxAtomic: '100',
        paidAuto: true,
        autoRoutes: [
          { id: selection.modelId, modelId: selection.modelId, maxTokens: 10 },
        ],
        depositAtomic: '10000',
        lifetimeMs: 3600000,
      },
    },
  );
  let saved: string | undefined;
  const client = devnetClient(
    new X402Budget({
      read: async () => saved,
      write: async (text) => {
        saved = text;
      },
    }),
  );
  client.listen = (callback) => {
    worker.on('message', callback);
    return () => worker.off('message', callback);
  };
  t.after(async () => {
    await client.close();
    await host.close();
    await router.close();
  });
  await client.connect(host.url, token);
  await client.authorize('1000');
  const chat = new ChatController('chat');
  const id = crypto.randomUUID();
  const conversation = chat.startPayment(
    'the question',
    { id: 'offer', offerId: 'offer', name: selection.modelId, free: !paid },
    id,
  )!;
  const pending = pendingPayment(chat, conversation, id);
  const shown: string[] = [];
  const show = () => {
    const { activity } = chat.getSnapshot().sessions[0]!.messages[1]!;
    const text = waitingText(activity!);
    if (shown.at(-1) !== text) shown.push(text);
  };
  show();
  const send = () =>
    client.send(
      id,
      'the question',
      undefined,
      paid ? BUYER_API.AUTO : OFFER_PRICING_KINDS.FREE,
      undefined,
      false,
      undefined,
      (sellerBusy) => {
        pending.sellerBusy?.(sellerBusy);
        show();
      },
    );
  return { send, shown, listeners: () => worker.listenerCount('message') };
}

for (const paid of [true, false]) {
  const kind = paid ? 'paid' : 'free';
  void test(`a ${kind} question refused by a busy seller says so until the seller takes it`, async (t) => {
    const chat = await app(t, paid, ['busy', 'busy'], 1500);
    await chat.send();
    assert.deepEqual(chat.shown, [WAITING, BUSY, WAITING]);
    assert.equal(chat.listeners(), 0);
  });

  void test(`a ${kind} question whose connection is refused never says the seller is busy`, async (t) => {
    const chat = await app(t, paid, ['unreached']);
    await chat.send();
    assert.deepEqual(chat.shown, [WAITING]);
  });

  void test(`a ${kind} question stops saying busy once the connection is refused`, async (t) => {
    const chat = await app(t, paid, ['busy', 'unreached']);
    await chat.send();
    assert.deepEqual(chat.shown, [WAITING, BUSY, WAITING]);
  });
}

void test('a seller that declines again right away keeps one steady notice', (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const told: boolean[] = [];
  const notice = sellerBusyNotice((busy) => told.push(busy));
  notice.asking();
  t.mock.timers.tick(5000);
  for (let refusal = 0; refusal < 3; refusal++) {
    notice.busy(true);
    notice.asking();
    t.mock.timers.tick(500);
  }
  assert.deepEqual(told, [true]);
  t.mock.timers.tick(500);
  assert.deepEqual(told, [true, false]);
  notice.busy(true);
  notice.asking();
  notice.close();
  t.mock.timers.tick(5000);
  assert.deepEqual(told, [true, false, true]);
});

void test('the notice is the approved sentence of the terminal, and only its own question reads it', () => {
  assert.equal(chatErrorReason(PAID_EXECUTION_CODES.BUSY), BUSY);
  assert.equal(waitingText({ started: 0, sellerBusy: true }), BUSY);
  assert.equal(waitingText({ started: 0, sellerBusy: false }), WAITING);
  const message = { kind: BUYER_SIDECAR.SELLER_WAIT, id: 'mine', busy: true };
  assert.equal(parseSellerWait(message, 'mine'), true);
  for (const other of [
    null,
    { ...message, id: 'other' },
    { ...message, kind: BUYER_SIDECAR.BUSY },
    { ...message, busy: 'yes' },
  ])
    assert.equal(parseSellerWait(other, 'mine'), undefined);
  assert.deepEqual(
    parseX402Progress({ id: 'turn', sellerBusy: true, text: 1 }),
    {
      id: 'turn',
      sellerBusy: true,
    },
  );
  assert.equal(parseX402Progress({ id: 'turn', sellerBusy: 'yes' }), null);
});
