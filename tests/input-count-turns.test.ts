import assert from 'node:assert/strict';
import { test } from 'node:test';

import { questionBoundFor } from '@gyblos/buyer/session-requirements';
import {
  fittedSessionAnswer,
  recountSessionInput,
} from '@gyblos/core/session-input';
import { BATCH_CHANNEL } from '@gyblos/protocol/batch-channel';
import {
  CONTROL_METERING_MODES,
  FREE_CHAT_ROLES,
} from '@gyblos/protocol/constants';

import { DECLARED_SELECTION } from './support/batch-declared-seller';
import { batchStreamFixture } from './support/batch-stream-fixture';

const MIB = 1024 * 1024;
const LEAST_TURNS = 4;
const ONE_WORD = 'xq'.repeat(MIB / 2 - 32);
const NUMBERS = '1234567890'.repeat(MIB / 10 - 8);
const MESSAGES = BATCH_CHANNEL.maxMessages - 1;

const asking = (contents: string[]) => ({
  messages: contents.map((content, index) => ({
    role: index % 2 ? FREE_CHAT_ROLES.ASSISTANT : FREE_CHAT_ROLES.USER,
    content,
  })),
  maxTokens: 1,
});
const uncounted = (first: number) =>
  Object.entries({
    'one long word': asking([`${first}${ONE_WORD}`]),
    numbers: asking([`${first}${NUMBERS}`]),
    'many short messages': asking(
      Array.from({ length: MESSAGES }, () => '1234567890'.repeat(90)),
    ),
  });

async function turnsDuring(work: () => Promise<unknown>) {
  let turns = 0;
  let next: NodeJS.Immediate;
  const count = () => {
    turns += 1;
    next = setImmediate(count);
  };
  next = setImmediate(count);
  try {
    await work();
  } finally {
    clearImmediate(next);
  }
  return turns;
}
async function declaredQuote() {
  const { quote } = (await batchStreamFixture()).request.params;
  return {
    ...quote,
    offer: {
      ...quote.offer,
      meteringMode: CONTROL_METERING_MODES.DECLARED,
      selection: DECLARED_SELECTION,
      maxAtomic: '1000000000',
      model: { ...quote.offer.model, contextTokens: 2 * MIB },
    },
  };
}

void test('other work runs while a buyer counts a long question', async () => {
  const bound = questionBoundFor(() => Promise.reject(new Error()));
  for (const [name, question] of uncounted(1)) {
    const turns = await turnsDuring(() =>
      bound(question, 'some-provider-model').inputTokens(),
    );
    assert.ok(turns >= LEAST_TURNS, `${name}: ${turns}`);
  }
});

void test('other work runs while a buyer fits the answer of a long question', async () => {
  const { offer } = await declaredQuote();
  for (const [name, question] of uncounted(2)) {
    const turns = await turnsDuring(async () =>
      fittedSessionAnswer(offer, question),
    );
    assert.ok(turns >= LEAST_TURNS, `${name}: ${turns}`);
  }
});

void test('other work runs while either side checks a long question', async () => {
  const quote = await declaredQuote();
  for (const [name, question] of uncounted(3)) {
    const turns = await turnsDuring(async () =>
      recountSessionInput(quote, question, { chat: () => 0 }),
    );
    assert.ok(turns >= LEAST_TURNS, `${name}: ${turns}`);
  }
});
