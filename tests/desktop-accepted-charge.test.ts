import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { EventEmitter, once } from 'node:events';
import { chmod, mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import test, { type TestContext } from 'node:test';
import { setTimeout as delay } from 'node:timers/promises';

import { CONFIG_ASSET_LABELS } from '@gyblos/config/constants';
import {
  batchPoolChannelPaths,
  batchPoolPathsIn,
} from '@gyblos/config/home-payments';
import { DEVNET_USDC } from '@gyblos/config/network';
import {
  parseChatArchive,
  projectChatArchive,
} from '@gyblos/desktop/chat-archive-model';
import { ChatController } from '@gyblos/desktop/chat-controller';
import { recordCharge, type ChatMessage } from '@gyblos/desktop/chat-state';
import { CHAT_FAILURE, PAYMENT_METHOD } from '@gyblos/desktop/constants';
import { FailedTurn } from '@gyblos/desktop/failed-turn';
import { chatSpentAtomic } from '@gyblos/desktop/spent-detail';
import { CHAT_ROLE, MESSAGE_STATE } from '@gyblos/desktop/ui-constants';
import { X402Budget } from '@gyblos/desktop/x402-budget';
import { chargeCost, chargeStatus } from '@gyblos/desktop/x402-cost';
import {
  emptyX402,
  parseX402Summary,
  type X402Record,
} from '@gyblos/desktop/x402-model';
import { chargeFollowUp } from '@gyblos/desktop/x402-review';
import { knownCharges } from '@gyblos/desktop/x402-uncharged';
import { reviewDesktopCharge } from '@gyblos/node/buyer-funding';
import { desktopOpening } from '@gyblos/node/desktop-opening';

import { sessionRig } from './support/batch-session';
import { renderView } from './support/desktop-markup';
import { policy } from './support/desktop-paid-chat';

async function stoppedChat(t: TestContext, transaction?: string) {
  const rig = await sessionRig({ mint: DEVNET_USDC, transaction });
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
  const files = {
    read: async () => saved,
    write: async (text: string) => {
      saved = text;
    },
  };
  const budget = new X402Budget(files, opening);
  const paid = { ...policy, payer: rig.terms.buyer };
  return {
    rig,
    budget,
    fetch,
    paid,
    reopened: () => new X402Budget(files, opening),
    async neverSent(id: string) {
      await budget.reserve(id, paid, randomUUID());
      await budget.recoverOpening();
    },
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

void test('a charge accepted while the chain does not answer is recorded without waiting for it', async (t) => {
  const chat = await stoppedChat(t);
  const pending = chat.rig.request(1);
  await chat.rig.buyer.begin(pending);
  await chat.rig.seller().reserve(pending, chat.rig.terms.buyerNodeId);
  await chat.stop('cut', 1, '0');
  const chain = new EventEmitter();
  const asked = once(chain, 'asked');
  t.after(() => chain.emit('end'));
  chat.fetch.mock.mockImplementation(async () => {
    chain.emit('asked');
    await once(chain, 'end');
    throw new Error('synthetic RPC outage');
  });
  const review = chat.review();
  await asked;
  const bill = await chat.rig.seller().finish(pending.requestId, '10');
  await chat.rig.buyer.approve(bill, '10');
  await chat.rig.buyer.acknowledge(pending.requestId);
  const late = delay(5000, 'still waiting', { ref: false });
  assert.equal(await Promise.race([review, late]), true);
  assert.equal(await chat.spent(), 10n);
});

void test('an answer stopped while another charge is being checked is looked at as soon as that check ends', async () => {
  const check = new EventEmitter();
  const looks: string[] = [];
  const summary = emptyX402();
  let rows = ['first'];
  const followUp = chargeFollowUp(
    {
      summary: async () => ({
        ...summary,
        uncertain: rows.map((id) => ({ id, sessionId: id, maxAtomic: '10' })),
      }),
      review: async () => {
        looks.push(rows.join());
        if (looks.length === 1) await once(check, 'end');
        else rows = [];
        return false;
      },
    },
    () => false,
    { review: async () => undefined },
  );
  followUp(true);
  await delay(20);
  rows = ['first', 'second'];
  followUp(true);
  check.emit('end');
  await delay(50);
  assert.deepEqual(looks, ['first', 'first,second']);
});

void test('an accepted charge that does not follow the total before the question stays unknown', async (t) => {
  const chat = await stoppedChat(t);
  await chat.rig.serve(1, '8');
  await chat.rig.serve(2, '10');
  await chat.stop('cut', 2, '7');
  assert.equal(await chat.review(), false);
  assert.equal(await chat.spent(), null);
});

void test('a charge the chain already settled is recorded with its transaction, also when the other channel file is unreadable', async (t) => {
  const transaction = '2'.repeat(88);
  const chat = await stoppedChat(t, transaction);
  await chat.rig.serve(1, '10');
  await chat.stop('cut', 1, '0');
  await chat.rig.seller().close();
  await chat.rig.buyer.reconcile((id) =>
    chat.rig.observeAt(chat.rig.buyerOptions.paths, id),
  );
  const pool = batchPoolPathsIn({ GYBLOS_HOME: chat.rig.root });
  const other = batchPoolChannelPaths(pool, chat.rig.terms.sellerNodeId);
  await mkdir(other.directory, { recursive: true, mode: 0o700 });
  await writeFile(other.state, 'not a channel', { mode: 0o600 });
  assert.equal(await chat.review(), true);
  const { records } = await chat.budget.summary();
  assert.equal(records[0]?.chargeAtomic, '10');
  assert.equal(records[0]?.transaction, transaction);
  assert.equal(records[0]?.sessionApproval, undefined);
});

void test('a charge of a closed channel is recorded when the chain names no transaction, and the file opens again', async (t) => {
  const chat = await stoppedChat(t);
  await chat.rig.serve(1, '10');
  await chat.stop('cut', 1, '0');
  const closed = { chargeAtomic: '10', transaction: null };
  assert.equal(await chat.budget.review(async () => closed), true);
  assert.equal(await chat.spent(), 10n);
  const { records, uncertain, blocked } = await chat.reopened().summary();
  assert.equal(uncertain, undefined);
  assert.equal(blocked, false);
  assert.equal(records.length, 1);
  const [saved] = records;
  assert.ok(saved);
  assert.equal(saved.transaction, null);
  assert.equal(chargeCost(saved, saved.policy).kind, 'recorded');
  assert.equal(chargeStatus(saved), 'Channel approval');
  assert.equal(
    chargeStatus({ ...saved, transaction: '2'.repeat(88) }),
    'Confirmed',
  );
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
const COST = { amount: '0.00001', unit: 'USDC', kind: 'recorded' };
function stoppedTurn(text: string) {
  const chat = new ChatController('chat');
  const model = { id: 'm', name: 'm', free: false };
  assert.ok(chat.startPayment('a question', model, 'cut'));
  chat.appendBuyer('chat', 'cut', text);
  chat.stopBuyer('chat', 'cut');
  const answer = () => chat.getSnapshot().sessions[0]!.messages.at(-1)!;
  return { chat, answer };
}
const nothing = () => {};
const shown = (message: ChatMessage) =>
  renderView(FailedTurn, {
    message,
    separateDraft: false,
    onConnections: nothing,
    onSellers: nothing,
    onEdit: nothing,
    onSettings: nothing,
  });

void test('the chat stops calling a charge unknown once it is recorded', () => {
  const { chat, answer } = stoppedTurn('Half an answer');
  chat.recordCharges([{ ...record, id: 'other' }]);
  assert.equal(answer().metrics, undefined);
  assert.match(shown(answer()), /The final charge is unknown\./);
  chat.recordCharges([record]);
  assert.deepEqual(answer().metrics?.cost, COST);
  const known = shown(answer());
  assert.match(known, /The USDC response was interrupted\./);
  assert.doesNotMatch(known, /unknown/);
  assert.match(known, /Edit question/);
  const before = chat.getSnapshot();
  chat.recordCharges([record]);
  assert.equal(chat.getSnapshot(), before);
});

void test('the first duplicate charge record wins and a free record adds no metrics', () => {
  const { chat, answer } = stoppedTurn('Half an answer');
  chat.recordCharges([
    { ...record, free: true },
    { ...record, chargeAtomic: '20' },
  ]);
  assert.equal(answer().metrics, undefined);
});

void test('a charged turn with no text says that no answer arrived and what it cost', () => {
  const { chat, answer } = stoppedTurn('');
  chat.recordCharges([record]);
  assert.deepEqual(answer().metrics?.cost, COST);
  assert.match(
    shown(answer()),
    /No answer arrived, but you were charged 0\.00001 USDC\./,
  );
});

void test('a recorded charge leaves completed answers and the saved chat valid', () => {
  const { chat, answer } = stoppedTurn('Half an answer');
  chat.recordCharges([record]);
  const saved = parseChatArchive(projectChatArchive(chat.getSnapshot()));
  assert.deepEqual(saved?.sessions[0]?.messages.at(-1)?.metrics?.cost, COST);
  const stopped = answer();
  const complete = {
    ...stopped,
    state: MESSAGE_STATE.COMPLETE,
    metrics: undefined,
  };
  assert.equal(recordCharge(complete, [record]), complete);
});

const ZERO = { amount: '0', unit: 'USDC', kind: 'settled' };

void test('an answer cut halfway says that nothing was charged once the seller proved it, also after a restart', async (t) => {
  const paid = await stoppedChat(t);
  const pending = paid.rig.request(1);
  await paid.rig.buyer.begin(pending);
  await paid.stop('cut', 1, '0');
  const { chat, answer } = stoppedTurn('Half an answer');
  const read = async (budget = paid.budget) => {
    chat.recordCharges(knownCharges(await budget.summary()));
    return shown(answer());
  };
  assert.match(await read(), /The final charge is unknown\./);
  const { channelId } = paid.rig.buyer.snapshot();
  assert.ok(channelId);
  await paid.rig.buyer.releaseDeclined?.(channelId, pending, true);
  assert.equal(await paid.review(), true);
  assert.deepEqual((await paid.budget.summary()).records, []);
  const known = await read(paid.reopened());
  assert.deepEqual(answer().metrics?.cost, ZERO);
  assert.doesNotMatch(known, /unknown/);
  assert.match(
    known,
    /The USDC response was interrupted\. No charge was made for this turn\./,
  );
  assert.match(known, /Edit question/);
  const saved = parseChatArchive(projectChatArchive(chat.getSnapshot()));
  assert.deepEqual(saved?.sessions[0]?.messages.at(-1)?.metrics?.cost, ZERO);
});

void test('a turn the buyer never sent does not wait for a charge that cannot come', async (t) => {
  const paid = await stoppedChat(t);
  const { chat, answer } = stoppedTurn('');
  assert.match(
    shown(answer()),
    /We don(?:'|&#x27;)t know yet if it was charged/,
  );
  await paid.neverSent('cut');
  chat.recordCharges(knownCharges(await paid.budget.summary()));
  assert.deepEqual(answer().metrics?.cost, ZERO);
  assert.match(shown(answer()), /No charge was made for this turn\./);
});

void test('a saved list of questions without a charge is checked before it is used', async (t) => {
  const paid = await stoppedChat(t);
  await paid.neverSent('cut');
  const summary = await paid.budget.summary();
  assert.deepEqual(summary.uncharged, [{ id: 'cut', mint: DEVNET_USDC }]);
  for (const uncharged of ['cut', [{ id: 'cut' }], [{ mint: DEVNET_USDC }]])
    assert.throws(() => parseX402Summary({ ...summary, uncharged }));
});
