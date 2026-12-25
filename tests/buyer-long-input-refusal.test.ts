import assert from 'node:assert/strict';
import { test } from 'node:test';

import { FreeSelectionFailure } from '@gyblos/buyer/free-execution';
import { carriedContext, tooLongForFree } from '@gyblos/buyer/input-size';
import type { RoutedModel } from '@gyblos/buyer/model-routes';
import { fundedQuestion, refusedByOlder } from '@gyblos/buyer/paid-answer';
import { delegatedFreeResends } from '@gyblos/buyer/quote-selection';
import { questionBoundFor } from '@gyblos/buyer/session-requirements';
import { SELLER_SELECTION_CODES } from '@gyblos/core/constants';
import { recountSessionInput } from '@gyblos/core/session-input';
import {
  BATCH_CHANNEL,
  requestBudgetBytes,
} from '@gyblos/protocol/batch-channel';
import {
  FREE_EXECUTION,
  FREE_EXECUTION_CODES,
} from '@gyblos/protocol/constants';
import type { InferenceBuildInput } from '@gyblos/protocol/inference';
import { PAID_EXECUTION_CODES } from '@gyblos/protocol/paid/constants';

import { withinCredit } from '../packages/buyer/src/free-context';
import { batchStreamFixture } from './support/batch-stream-fixture';

const batchExecution = (await batchStreamFixture()).request.params;
const FULL = { code: FREE_EXECUTION_CODES.LIMIT, sent: false };
const asking = (content: string, tool = ''): InferenceBuildInput => ({
  messages: [{ role: 'user', content }],
  ...(tool && {
    tools: [{ name: 'write', parameters: JSON.stringify({ tool }) }],
  }),
  maxTokens: 1,
});
const funded = (input: InferenceBuildInput) =>
  fundedQuestion(
    {
      manager: {
        questionFor: questionBoundFor(() => Promise.reject(new Error())),
      },
      config: {},
      permission: undefined,
    },
    input,
    { selection: { modelId: 'some-model', variant: null, quantization: null } },
  );

void test('a conversation no request can carry gets the full context error before any quote', () => {
  const most = BATCH_CHANNEL.inputBytes;
  assert.doesNotThrow(() => funded(asking('x'.repeat(most))));
  for (const input of [
    asking('x'.repeat(most + 1)),
    asking('x'.repeat(most - 10_000), 'y'.repeat(20_000)),
    asking('"'.repeat(most - 1000)),
  ])
    assert.throws(() => funded(input), FULL);
});

void test('a long conversation that only older sellers could answer ends as full context', () => {
  const question = funded(
    asking('x'.repeat(BATCH_CHANNEL.standardInputBytes + 1)),
  );
  const error = new FreeSelectionFailure({
    ok: false,
    code: SELLER_SELECTION_CODES.NO_CANDIDATES,
  });
  const answered = (...busy: string[]) =>
    delegatedFreeResends(false).selectionError(
      error,
      refusedByOlder(question, { wait: { busyNow: () => new Set(busy) } }),
    );
  assert.equal(answered(), error);
  question.longInput!.refusedBy.add('34'.repeat(32));
  assert.equal(answered('56'.repeat(32)), error);
  assert.throws(() => {
    throw answered();
  }, FULL);
});

void test('a free request is too long by its text or by its JSON', () => {
  assert.equal(tooLongForFree(asking('x'.repeat(200_000))), false);
  assert.equal(
    tooLongForFree(asking('x'.repeat(FREE_EXECUTION.inputBytes + 1))),
    true,
  );
  assert.equal(tooLongForFree(asking('"'.repeat(200_000))), true);
});

void test('the announced context is what welcome credit carries while it pays', async () => {
  const model = {} as RoutedModel;
  const limits = { contextTokens: 262_144, paidOnly: true };
  for (const [credit, context] of [
    [false, 209_715],
    [true, 52_428],
  ] as const) {
    const read = withinCredit(async () => limits, {
      welcome: { required: async () => credit },
    });
    const found = await read!(model, AbortSignal.timeout(1000));
    assert.equal(carriedContext(found!), context);
  }
});

void test('text far past the context of its model is refused without counting it', async () => {
  const { quote } = batchExecution;
  let counted = 0;
  const meter = { chat: () => ++counted, output: () => 0 };
  const most = quote.offer.model.contextTokens * 8;
  await recountSessionInput(quote, asking('x'.repeat(most)), meter);
  assert.equal(counted, 1);
  await assert.rejects(
    recountSessionInput(quote, asking('x'.repeat(most + 1)), meter),
    { code: PAID_EXECUTION_CODES.LIMIT },
  );
  assert.equal(counted, 1);
});

const budgetOf = (content: string) =>
  requestBudgetBytes({
    ...batchExecution.input,
    maxTokens: 1,
    messages: [{ role: 'user', content }],
  });
void test('a long request paid in parts has room for its conversation and its approvals', () => {
  const short = budgetOf('x');
  const long = budgetOf('x'.repeat(BATCH_CHANNEL.standardInputBytes + 1));
  assert.equal(short, BATCH_CHANNEL.standardRequestBytes);
  assert.equal(long, short + BATCH_CHANNEL.requestBytes);
});
