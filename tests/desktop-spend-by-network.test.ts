import assert from 'node:assert/strict';
import test from 'node:test';

import {
  DEVNET,
  DEVNET_USDC,
  MAINNET,
  MAINNET_USDC,
} from '@gyblos/config/network';
import { ChatController } from '@gyblos/desktop/chat-controller';
import { chatUsage } from '@gyblos/desktop/chat-usage';
import { conversationSpend, spendTotal } from '@gyblos/desktop/spend-total';
import { modelUsage } from '@gyblos/desktop/usage-period';
import { emptyX402, type X402Record } from '@gyblos/desktop/x402-model';
import type { BuyerApiPolicy } from '@gyblos/protocol/buyer-api';

import { policy } from './support/desktop-paid-chat';

const TEST: BuyerApiPolicy = { ...policy, network: DEVNET, mint: DEVNET_USDC };
const REAL: BuyerApiPolicy = {
  ...policy,
  network: MAINNET,
  mint: MAINNET_USDC,
};
const OTHER: BuyerApiPolicy = {
  ...policy,
  network: DEVNET,
  mint: '1'.repeat(32),
};
const charge = (
  id: string,
  chargeAtomic: string,
  allowed = REAL,
): X402Record => ({
  id,
  sessionId: 'session',
  at: 1,
  chargeAtomic,
  transaction: '2'.repeat(88),
  free: false,
  policy: allowed,
});

void test('spending is added per network, never test and real money together', () => {
  assert.equal(
    spendTotal([
      charge('a', '1000000', TEST),
      charge('b', '20000'),
      charge('c', '30000'),
    ]),
    'Mainnet 0.05 USDC, Testnet 1.00 USDC',
  );
  assert.equal(spendTotal([charge('a', '10')]), '0.00001 USDC');
  assert.equal(spendTotal([charge('a', '10', TEST)]), 'Testnet 0.00001 USDC');
});

void test('a payment in another token is never called USDC', () => {
  assert.equal(
    spendTotal([charge('b', '10', TEST), charge('a', '10', OTHER)]),
    'Testnet 0.00001 USDC, Testnet 10 atomic units',
  );
});

function conversation(ids: readonly string[]) {
  const chat = new ChatController('chat');
  const model = { id: 'm', name: 'm', free: false };
  for (const id of ids) {
    assert.ok(chat.startPayment('a question', model, id));
    chat.completePayment('chat', id, 'an answer', model, {
      inputTokens: null,
      outputTokens: null,
      firstTokenMs: null,
      generationMs: null,
      responseMs: 1,
      cost: { amount: '0.00001', unit: 'USDC', kind: 'settled' },
    });
  }
  return chat.getSnapshot().sessions;
}

void test('a conversation shows what it spent on each network', () => {
  const answers = conversation(['a', 'b'])[0]!.messages.filter(
    ({ role }) => role === 'assistant',
  );
  const records = [charge('a', '10', TEST), charge('b', '20')];
  assert.equal(
    conversationSpend(answers, records),
    'Mainnet 0.00002 USDC, Testnet 0.00001 USDC',
  );
  assert.equal(
    conversationSpend(answers, records.slice(1)),
    '0.00002 USDC, 0.00001 USDC elsewhere',
  );
  assert.equal(conversationSpend(answers, []), '0.00002 USDC elsewhere');
  assert.equal(conversationSpend(answers, undefined), 'Cost unavailable');
  const [first, last] = answers;
  assert.ok(first && last);
  const unknown = { id: last.id, model: last.model };
  assert.equal(
    conversationSpend([first, unknown], []),
    'At least 0.00001 USDC elsewhere',
  );
  assert.equal(conversationSpend([unknown], []), 'Cost unavailable');
  assert.equal(
    conversationSpend(
      answers.map((item) => ({
        ...item,
        model: { ...item.model, free: true },
      })),
      [],
    ),
    'Free',
  );
});

void test('usage by model keeps the network and token of every payment', () => {
  const records = [charge('a', '10', TEST), charge('b', '20')];
  const events = chatUsage(
    conversation(['a', 'b']),
    { state: { summary: { ...emptyX402(), available: true, records } } },
    () => {},
  );
  const [row] = modelUsage(events, 0, 2);
  assert.equal(row?.requests, 2);
  assert.equal(
    spendTotal(row?.charges ?? []),
    'Mainnet 0.00002 USDC, Testnet 0.00001 USDC',
  );
});
