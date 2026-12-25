import assert from 'node:assert/strict';
import { test } from 'node:test';

import { PAID_BUYER_CODES } from '@gyblos/buyer/constants';
import {
  executeBuyerFree,
  FreeSelectionFailure,
} from '@gyblos/buyer/free-execution';
import {
  createOptionRefusals,
  RefusedOptionsError,
  type OptionRefusals,
} from '@gyblos/buyer/option-refusals';
import { delegatedFreeResends } from '@gyblos/buyer/quote-selection';
import { selectVerifiedBuyerQuote } from '@gyblos/buyer/selection';
import {
  createSnapshotCache,
  type SnapshotCache,
} from '@gyblos/buyer/selection-cache';
import { refusals } from '@gyblos/buyer/session-retirement';
import { parseBuyerRoutingPolicy } from '@gyblos/core/buyer-routing';
import { SELLER_SELECTION_CODES } from '@gyblos/core/constants';
import { PaidBuyerError } from '@gyblos/node/buyer-paid-error';
import { createBuyerRouter } from '@gyblos/node/buyer-routing';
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
import { portsFor, routeSetup } from './support/requote-routed';

const { TEMPERATURE } = REQUEST_OPTIONS;
const IDLE = { blocker: null, channelRemainingAtomic: null };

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

for (const required of [false, true])
  void test(`without an API key a free seller that refuses its ${required ? 'needed' : 'optional'} option does not stop the question`, async (t) => {
    const setup = await routeSetup(t);
    const zero = { inputAtomicPerMtok: '0', outputAtomicPerMtok: '0' };
    const quoted = {
      ...setup.first,
      offer: { ...setup.first.offer, prices: zero, maxAtomic: '0' },
    };
    const sent: [string, unknown][] = [];
    setup.dependencies.resendAfterSend = true;
    setup.dependencies.execute = async ({ nodeId }, { input }) => {
      sent.push([nodeId, input.options]);
      if (nodeId === FIRST && input.options) throw refusal();
      return answer;
    };
    const unused = async (): Promise<never> => {
      throw new Error('nothing is paid');
    };
    const routed = portsFor(
      setup,
      {
        unresolved: async () => false,
        preflight: unused,
        checkChannel: unused,
        execute: unused,
        pinned: async () => IDLE,
        retired: async () => IDLE,
      },
      undefined,
      { selections: new Map(), sending: new Map() },
      [],
      {
        sellers: [
          {
            nodeId: FIRST,
            get quote() {
              return serving(quoted, FIRST, !sent.length);
            },
          },
          { nodeId: SECOND, quote: serving(quoted, SECOND, true) },
        ],
        input: question(required),
        retries: delegatedFreeResends(false),
      },
    );
    const router = createBuyerRouter({
      policy: parseBuyerRoutingPolicy(undefined),
      priceCeilings: setup.request.priceCeilings,
      unresolved: async () => false,
      reference: async () => undefined,
    });
    t.after(() => router.close());
    const { result } = await router.execute(routed, AbortSignal.timeout(5000));
    assert.equal(result.text, 'answer');
    assert.deepEqual(sent, [
      [FIRST, { temperature: 200_000 }],
      required ? [SECOND, { temperature: 200_000 }] : [FIRST, undefined],
    ]);
  });

void test('a buyer that never sends a question again learns the optional option for the next one', async () => {
  const { quote } = await (await freeSellerFixture()).request();
  const { selection } = quote.offer;
  const optionRefusals = createOptionRefusals();
  const ask = (required: boolean) =>
    executeBuyerFree(question(required), {
      resendAfterSend: false,
      optionRefusals,
      select: async (_excluded, _signal, needs) => {
        const refused = needs?.optionRefusals?.refused(
          FIRST,
          selection,
          [TEMPERATURE],
          Date.now(),
        );
        return {
          nodeId: FIRST,
          quote: serving(quote, FIRST, !refused?.length),
        };
      },
      execute: async (_winner, { input }) => {
        if (input.options) throw refusal();
        return answer;
      },
    }).then(
      ({ text }) => text,
      ({ code }: { code?: string }) => code,
    );
  const { UNSUPPORTED } = FREE_EXECUTION_CODES;
  assert.deepEqual(
    [await ask(true), await ask(false), await ask(false)],
    [UNSUPPORTED, UNSUPPORTED, 'answer'],
  );
});

void test('after a free seller refuses an option the question may still go to a paid one', async () => {
  const { config, wire } = await selectionFixture();
  await wire.close();
  const retries = delegatedFreeResends(false);
  const refused = refusal();
  retries.onRefused?.(refused);
  assert.equal(retries.request(config.request), config.request);
  assert.equal(retries.takeRefusal(), true);
  assert.equal(retries.takeRefusal(), false);
  assert.equal(
    retries.selectionError(new PaidBuyerError(PAID_BUYER_CODES.UNAVAILABLE)),
    refused,
  );
  const unresolved = new PaidBuyerError(PAID_BUYER_CODES.UNRESOLVED);
  assert.equal(retries.selectionError(unresolved), unresolved);
  retries.onRefused?.(refused);
  assert.equal(retries.onRefused, undefined);
});
