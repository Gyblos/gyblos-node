import assert from 'node:assert/strict';
import { test } from 'node:test';

import {
  executeBuyerFree,
  FreeSelectionFailure,
} from '@gyblos/buyer/free-execution';
import {
  createOptionRefusals,
  RefusedOptionsError,
  type OptionRefusals,
} from '@gyblos/buyer/option-refusals';
import { selectVerifiedBuyerQuote } from '@gyblos/buyer/selection';
import {
  createSnapshotCache,
  type SnapshotCache,
} from '@gyblos/buyer/selection-cache';
import { refusals } from '@gyblos/buyer/session-retirement';
import { SELLER_SELECTION_CODES } from '@gyblos/core/constants';
import {
  FREE_EXECUTION_CODES,
  REQUEST_OPTIONS,
} from '@gyblos/protocol/constants';

import { selectionFixture } from './support/buyer-selection';
import { freeSellerFixture } from './support/free-seller';
import {
  answer,
  FIRST,
  question,
  refusal,
  SECOND,
  serving,
} from './support/option-question';

const { TEMPERATURE } = REQUEST_OPTIONS;

void test('a free seller that refuses an option and then does not fit is asked once more, not for ever', async () => {
  const { quote } = await (await freeSellerFixture()).request();
  const { model } = quote.offer;
  let selected = 0;
  let sent = 0;
  const result = executeBuyerFree(
    question(false),
    {
      resendAfterSend: true,
      select: async (excluded) => {
        if (excluded.has(FIRST) || ++selected > 20)
          throw new FreeSelectionFailure({
            ok: false,
            code: SELLER_SELECTION_CODES.NO_CANDIDATES,
          });
        const { offer } = serving(quote, FIRST, !sent);
        const contextTokens = sent ? 1 : model.contextTokens;
        return {
          nodeId: FIRST,
          quote: {
            ...quote,
            offer: { ...offer, model: { ...model, contextTokens } },
          },
        };
      },
      execute: async () => {
        sent++;
        throw refusal();
      },
    },
    undefined,
    async () => {},
  );
  await assert.rejects(result, { code: FREE_EXECUTION_CODES.UNSUPPORTED });
  assert.deepEqual([selected, sent], [2, 1]);
});

async function askThrough(
  able: Awaited<ReturnType<typeof selectionFixture>>,
  snapshots: SnapshotCache,
  optionRefusals: OptionRefusals,
  content: string,
  required: boolean,
) {
  const { config } = able;
  return executeBuyerFree(
    question(required, content),
    {
      resendAfterSend: true,
      receiptNow: able.dependencies.now,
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
          {
            ...able.dependencies,
            snapshots,
            optionRefusals: needs?.optionRefusals,
          },
          signal,
        );
        if (!result.ok) throw new FreeSelectionFailure(result);
        const { candidate, quote } = result.winner;
        return { nodeId: candidate.nodeId, quote };
      },
      execute: async (_winner, { input }) => {
        if (content === 'malformed') throw refusal();
        return { ...answer, text: String(input.options?.temperature) };
      },
    },
    undefined,
    async () => {},
  ).then(
    ({ text }) => text,
    (error: { code?: string }) => error.code,
  );
}

for (const required of [true, false])
  void test(`a malformed question does not keep the next one from the seller that applies its ${required ? 'needed' : 'optional'} option`, async (t) => {
    const able = await selectionFixture(true, (context) => ({
      ...context,
      models: context.models.map((model) => ({
        ...model,
        options: [TEMPERATURE],
      })),
    }));
    t.after(() => able.wire.close());
    const snapshots = createSnapshotCache();
    const memory = createOptionRefusals();
    const ask = (content: string) =>
      askThrough(able, snapshots, memory, content, required);
    assert.deepEqual(
      [await ask('good'), await ask('malformed'), await ask('good')],
      ['200000', FREE_EXECUTION_CODES.UNSUPPORTED, '200000'],
    );
  });

void test('a paid question stops after two sellers refuse its options', async () => {
  const long = refusals({}, {});
  const refuse = (nodeId: string) =>
    long.paid(nodeId, async () => {
      throw new RefusedOptionsError(nodeId, false);
    });
  assert.equal(await refuse(FIRST), undefined);
  assert.equal(long.takeRefusal(), true);
  await assert.rejects(refuse(SECOND), { nodeId: SECOND });
  assert.equal(long.takeRefusal(), false);
});
