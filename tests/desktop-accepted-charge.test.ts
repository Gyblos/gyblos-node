import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { chmod, mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import test, { type TestContext } from 'node:test';

import { CONFIG_ASSET_LABELS } from '@gyblos/config/constants';
import { DEVNET_USDC } from '@gyblos/config/network';
import type { ChatMessage } from '@gyblos/desktop/chat-state';
import { CHAT_FAILURE, PAYMENT_METHOD } from '@gyblos/desktop/constants';
import { FailedTurn } from '@gyblos/desktop/failed-turn';
import { ResponseMetrics } from '@gyblos/desktop/response-metrics-view';
import { chatSpentAtomic } from '@gyblos/desktop/spent-detail';
import { CHAT_ROLE, MESSAGE_STATE } from '@gyblos/desktop/ui-constants';
import { X402Budget } from '@gyblos/desktop/x402-budget';
import { emptyX402, type X402Record } from '@gyblos/desktop/x402-model';
import { reviewDesktopCharge } from '@gyblos/node/buyer-funding';
import { desktopOpening } from '@gyblos/node/desktop-opening';

import { sessionRig } from './support/batch-session';
import { renderView } from './support/desktop-markup';
import { policy } from './support/desktop-paid-chat';

async function stoppedChat(t: TestContext) {
  const rig = await sessionRig({ mint: DEVNET_USDC });
  t.after(rig.dispose);
  await rig.open();
  const home = { GYBLOS_HOME: rig.root };
  const role = join(rig.root, 'buyer', 'role.json');
  await mkdir(join(rig.root, 'buyer'), { recursive: true });
  await writeFile(
    role,
    JSON.stringify({
      schemaVersion: 1,
      role: 'buyer',
      rpcUrl: 'http://127.0.0.1:9',
      mint: DEVNET_USDC,
      assetLabel: CONFIG_ASSET_LABELS.TEST_TOKEN,
      nodeId: rig.terms.buyerNodeId,
      buyer: rig.terms.buyer,
    }),
  );
  await chmod(role, 0o600);
  const fetch = t.mock.method(globalThis, 'fetch', async () => {
    throw new Error('synthetic RPC outage');
  });
  let saved: string | undefined;
  const opening = desktopOpening(home);
  const budget = new X402Budget(
    {
      read: async () => saved,
      write: async (text) => {
        saved = text;
      },
    },
    opening,
  );
  const paid = { ...policy, payer: rig.terms.buyer };
  return {
    rig,
    budget,
    fetch,
    paid,
    async stop(id: string, index: number, baseAtomic: string) {
      const intent = randomUUID();
      await budget.reserve(id, paid, intent);
      await opening.consume(intent, {
        channelId: rig.buyer.snapshot().channelId,
        sellerNodeId: rig.terms.sellerNodeId,
        requestId: rig.request(index).requestId,
        baseAtomic,
      });
      await budget.recoverOpening();
    },
    review: () =>
      budget.review((ref, allowed) =>
        reviewDesktopCharge(home, ref, allowed, t.signal),
      ),
    async spent() {
      return chatSpentAtomic(
        { policy: paid, summary: await budget.summary() },
        0,
      );
    },
  };
}

void test('a stopped answer counts as spent once the seller accepted its charge, while the channel stays open', async (t) => {
  const chat = await stoppedChat(t);
  await chat.rig.serve(1, '8');
  await chat.rig.serve(2, '10');
  await chat.stop('cut', 2, '8');
  assert.equal(await chat.spent(), null);
  assert.equal(await chat.review(), true);
  assert.equal(await chat.spent(), 10n);
  assert.equal(chat.fetch.mock.callCount(), 0);
  const { records, uncertain } = await chat.budget.summary();
  assert.equal(uncertain, undefined);
  assert.deepEqual(records[0]?.sessionApproval, {
    approvedAtomic: '10',
    cumulativeAtomic: '18',
    depositAtomic: '1000',
  });
  assert.equal(records[0]?.transaction, null);
});

void test('a charge the seller has not accepted stays unknown', async (t) => {
  const chat = await stoppedChat(t);
  const pending = chat.rig.request(1);
  await chat.rig.buyer.begin(pending);
  await chat.rig.seller().reserve(pending, chat.rig.terms.buyerNodeId);
  await chat.stop('cut', 1, '0');
  assert.equal(await chat.review(), false);
  const bill = await chat.rig.seller().finish(pending.requestId, '10');
  await chat.rig.buyer.approve(bill, '10');
  assert.equal(await chat.review(), false);
  assert.equal(await chat.spent(), null);
  await chat.rig.buyer.acknowledge(pending.requestId);
  assert.equal(await chat.review(), true);
  assert.equal(await chat.spent(), 10n);
});

void test('an accepted charge that does not follow the total before the question stays unknown', async (t) => {
  const chat = await stoppedChat(t);
  await chat.rig.serve(1, '8');
  await chat.rig.serve(2, '10');
  await chat.stop('cut', 2, '7');
  assert.equal(await chat.review(), false);
  assert.equal(await chat.spent(), null);
});

const record = {
  id: 'cut',
  sessionId: 'cut',
  at: 1,
  chargeAtomic: '10',
  transaction: null,
  sessionApproval: {
    approvedAtomic: '10',
    cumulativeAtomic: '18',
    depositAtomic: '1000',
  },
  free: false,
  policy,
};
const turn = (text: string): ChatMessage => ({
  id: 'cut-assistant',
  role: CHAT_ROLE.ASSISTANT,
  text,
  model: { id: 'm', name: 'm', free: false },
  state: MESSAGE_STATE.STOPPED,
  failureReason: CHAT_FAILURE.INTERRUPTED,
  tools: [],
  paymentMethod: PAYMENT_METHOD.USDC,
  paymentSessionId: 'cut',
  sentAt: null,
});
type Buyer = NonNullable<Parameters<typeof FailedTurn>[0]['buyer']>;
function buyer(records: X402Record[]): Buyer {
  return {
    state: {
      policy,
      summary: { ...emptyX402(), sessionId: 'cut', records },
    },
    busy: false,
    settled: true,
    run: async () => null,
    stop: async () => {},
    flush: () => {},
    refresh: async () => true,
  };
}
const nothing = () => {};
const failed = (message: ChatMessage, records: X402Record[]) =>
  renderView(FailedTurn, {
    message,
    buyer: buyer(records),
    separateDraft: false,
    onConnections: nothing,
    onSellers: nothing,
    onEdit: nothing,
    onSettings: nothing,
  });
const details = (message: ChatMessage, records: X402Record[]) =>
  renderView(ResponseMetrics, { message, records });

void test('the chat stops calling a charge unknown once it is recorded', () => {
  for (const text of ['Half an answer', '']) {
    const known = failed(turn(text), [record]);
    assert.match(known, /The USDC response was interrupted\./);
    assert.doesNotMatch(known, /unknown|know yet if it was charged/);
    assert.match(known, /Edit question/);
    assert.doesNotMatch(known, /Check status|Check channels/);
  }
  for (const records of [[], [{ ...record, id: 'other' }]]) {
    assert.match(
      failed(turn('Half an answer'), records),
      /The final charge is unknown\..*Check status/,
    );
    assert.match(failed(turn(''), records), /know yet if it was charged/);
  }
});

void test('the details of a stopped answer show its recorded charge', () => {
  assert.match(
    details(turn('Half an answer'), [record]),
    /Recorded cost.*USDC.*0\.00001/,
  );
  assert.match(details(turn('Half an answer'), []), /Response cost.*—/);
});
