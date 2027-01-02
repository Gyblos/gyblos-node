import assert from 'node:assert/strict';
import { test } from 'node:test';

import { SOLANA_NETWORKS } from '@gyblos/config/network';
import type { ChatMessage } from '@gyblos/desktop/chat-state';
import { networkSelectorVisible } from '@gyblos/desktop/developer-mode';
import { quickActions } from '@gyblos/desktop/quick-actions';
import { ResponseSummary } from '@gyblos/desktop/response-summary';

import { renderMarkup } from './support/desktop-markup';

const { DEVNET, MAINNET } = SOLANA_NETWORKS;

void test('the network selector shows in Developer mode, or while the app is on Testnet', () => {
  assert.equal(networkSelectorVisible(false, MAINNET), false);
  assert.equal(networkSelectorVisible(false, null), false);
  assert.equal(networkSelectorVisible(true, MAINNET), true);
  assert.equal(networkSelectorVisible(true, null), true);
  assert.equal(networkSelectorVisible(false, DEVNET), true);
});

void test('quick actions list pages, chats and models, and a search ranks models before chats', () => {
  const lists = {
    pages: [
      { id: 'models', label: 'Models' },
      { id: 'payments', label: 'Billing' },
    ],
    chats: [
      { id: 'a', label: 'Qwen notes' },
      { id: 'b', label: 'Trip plan' },
    ],
    models: [{ id: 'm', label: 'Qwen3 0.6B' }],
  };
  const ids = (query: string) =>
    quickActions(lists, query).map((item) => item.key);
  assert.deepEqual(ids(''), [
    'page-models',
    'page-payments',
    'chat-a',
    'chat-b',
    'model-m',
  ]);
  assert.deepEqual(ids(' QWEN '), ['model-m', 'chat-a']);
  assert.deepEqual(ids('nothing'), []);
});

void test('a finished answer sums up seller, speed, tokens, time and cost without inventing any of them', () => {
  const message: ChatMessage = {
    id: 'answer',
    role: 'assistant',
    text: 'Hello',
    state: 'complete',
    tools: [],
    paymentMethod: 'usdc',
    sentAt: null,
    model: { id: 'offer', name: 'qwen3-0.6b', free: false },
  };
  const html = renderMarkup(
    ResponseSummary({
      message: {
        ...message,
        seller: 'Seller 4b91',
        metrics: {
          inputTokens: 40,
          outputTokens: 60,
          responseMs: 2000,
          firstTokenMs: 1000,
          generationMs: 1000,
          cost: { kind: 'recorded', amount: '0.0002', unit: 'USDC' },
        },
      },
    }),
  );
  assert.match(html, /Seller 4b91/);
  assert.match(html, /100 tokens/);
  assert.match(html, /2\.00 s/);
  assert.match(html, /0\.0002 USDC/);
  const unknown = renderMarkup(ResponseSummary({ message }));
  assert.match(unknown, /Cost unavailable/);
  assert.doesNotMatch(unknown, /tokens|tok\/s|Seller/);
  const free = renderMarkup(
    ResponseSummary({
      message: { ...message, model: { ...message.model, free: true } },
    }),
  );
  assert.match(free, />Free</);
});
