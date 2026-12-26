import assert from 'node:assert/strict';
import { test, type TestContext } from 'node:test';

import {
  executeBuyerFree,
  FreeSelectionFailure,
} from '@gyblos/buyer/free-execution';
import { createOptionRefusals } from '@gyblos/buyer/option-refusals';
import { selectVerifiedBuyerQuote } from '@gyblos/buyer/selection';
import { createSnapshotCache } from '@gyblos/buyer/selection-cache';
import {
  FREE_EXECUTION_CODES,
  REQUEST_OPTIONS,
} from '@gyblos/protocol/constants';

import { selectionFixture } from './support/buyer-selection';
import { answer, refusal } from './support/option-question';

const { TEMPERATURE, JSON_SCHEMA } = REQUEST_OPTIONS;
const { UNSUPPORTED } = FREE_EXECUTION_CODES;
const QUESTION = {
  messages: [{ role: 'user' as const, content: 'hello' }],
  maxTokens: 10,
  options: {
    temperature: 200_000,
    response_format: {
      type: JSON_SCHEMA,
      name: 'answer',
      schema: '{"type":"object"}',
    },
  },
  preferred: [TEMPERATURE],
};
type Serves = (warm: boolean) => boolean;
const never: Serves = () => false;
const cold: Serves = (warm) => !warm;
const always: Serves = () => true;

async function asking(t: TestContext, inOrder: readonly Serves[]) {
  const sellers = await Promise.all(
    inOrder.map(() =>
      selectionFixture(true, (context) => ({
        ...context,
        models: context.models.map((model) => ({
          ...model,
          options: [TEMPERATURE, JSON_SCHEMA],
        })),
      })),
    ),
  );
  t.after(() => Promise.all(sellers.map(({ wire }) => wire.close())));
  const [first] = sellers;
  assert.ok(first);
  const config = {
    ...first.config,
    sellers: sellers.flatMap((seller) => seller.config.sellers),
  };
  const dependencies = {
    ...first.dependencies,
    snapshots: createSnapshotCache(),
    connect: async ({ nodeId }: { nodeId: string }) => {
      const found = sellers.find(
        (seller) => seller.config.sellers[0]?.nodeId === nodeId,
      );
      assert.ok(found);
      return found.client;
    },
  };
  const optionRefusals = createOptionRefusals();
  const met: string[] = [];
  return async () => {
    const sent: string[] = [];
    const end = await executeBuyerFree(
      QUESTION,
      {
        resendAfterSend: true,
        receiptNow: dependencies.now,
        optionRefusals,
        select: async (excluded, signal, needs) => {
          const result = await selectVerifiedBuyerQuote(
            {
              ...config,
              sellers: config.sellers.filter(
                ({ nodeId }) => !excluded.has(nodeId),
              ),
              request: { ...config.request, optionNeeds: needs?.optionNeeds },
            },
            { ...dependencies, optionRefusals: needs?.optionRefusals },
            signal,
          );
          if (!result.ok) throw new FreeSelectionFailure(result);
          const { candidate, quote } = result.winner;
          return { nodeId: candidate.nodeId, quote };
        },
        execute: async ({ nodeId }, { input }) => {
          if (!met.includes(nodeId)) met.push(nodeId);
          const place = met.indexOf(nodeId);
          const warm = input.options?.temperature !== undefined;
          sent.push(`${place + 1}${warm ? ' with temperature' : ''}`);
          if (!inOrder[place]?.(warm)) throw refusal();
          return answer;
        },
      },
      undefined,
      async () => {},
    ).then(
      ({ text }) => text,
      (error: { code?: string }) => error.code,
    );
    return [...sent, end];
  };
}

void test('a free question whose schema a seller refuses asks a new seller each time, and the next one starts with a seller that did not refuse', async (t) => {
  const ask = await asking(t, [never, never, never, always]);
  assert.deepEqual(await ask(), ['1 with temperature', '2', '3', UNSUPPORTED]);
  assert.deepEqual(await ask(), ['4 with temperature', answer.text]);
});

void test('a free question comes back without the optional option to the seller that refused both when the other one refuses too', async (t) => {
  const ask = await asking(t, [cold, never]);
  assert.deepEqual(await ask(), ['1 with temperature', '2', '1', answer.text]);
});

void test('a free question that the only seller refuses with the optional option is asked there again without it', async (t) => {
  const ask = await asking(t, [cold]);
  assert.deepEqual(await ask(), ['1 with temperature', '1', answer.text]);
});
