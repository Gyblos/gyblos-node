import assert from 'node:assert/strict';
import { test, type TestContext } from 'node:test';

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
import { classifyPaidError } from '@gyblos/buyer/session-errors';
import { refusals } from '@gyblos/buyer/session-retirement';
import { parseBuyerRoutingPolicy } from '@gyblos/core/buyer-routing';
import { SELLER_SELECTION_CODES } from '@gyblos/core/constants';
import {
  PaidBuyerError,
  UnsentSellerBusyError,
} from '@gyblos/node/buyer-paid-error';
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
  able: Pick<Awaited<ReturnType<typeof selectionFixture>>, 'config'> & {
    dependencies: Parameters<typeof selectVerifiedBuyerQuote>[1] & {
      now: () => number;
    };
  },
  snapshots: SnapshotCache,
  optionRefusals: OptionRefusals,
  content: string,
  required: boolean,
  resendAfterSend = true,
) {
  const { config } = able;
  return executeBuyerFree(
    question(required, content),
    {
      resendAfterSend,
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
        if (
          content === 'malformed' ||
          (content === 'unapplied' && input.options)
        )
          throw refusal();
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

void test('a malformed question that needed an option does not take it from the next one that prefers it', async (t) => {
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
  const ask = (content: string, required: boolean) =>
    askThrough(able, snapshots, memory, content, required);
  assert.deepEqual(
    [await ask('malformed', true), await ask('good', false)],
    [FREE_EXECUTION_CODES.UNSUPPORTED, '200000'],
  );
});

void test('a buyer that never sends a question again leaves out only the optional option that was refused', async (t) => {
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
  const ask = (content: string, required: boolean) =>
    askThrough(able, snapshots, memory, content, required, false);
  assert.deepEqual(
    [
      await ask('unapplied', false),
      await ask('unapplied', false),
      await ask('good', true),
    ],
    [FREE_EXECUTION_CODES.UNSUPPORTED, 'undefined', '200000'],
  );
});

void test('a value that the engine refuses does not keep a later question from the seller that needs another value', async (t) => {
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
  const ask = (content: string, required: boolean) =>
    askThrough(able, snapshots, memory, content, required);
  assert.deepEqual(
    [await ask('unapplied', false), await ask('good', true)],
    ['undefined', '200000'],
  );
});

void test('a free question goes on without its optional option after two sellers refuse it', async (t) => {
  const sellers = await Promise.all(
    [1, 2, 3].map(() =>
      selectionFixture(true, (context) => ({
        ...context,
        models: context.models.map((model) => ({
          ...model,
          options: [TEMPERATURE],
        })),
      })),
    ),
  );
  t.after(() => Promise.all(sellers.map(({ wire }) => wire.close())));
  const [first] = sellers;
  assert.ok(first);
  const every = {
    ...first,
    config: {
      ...first.config,
      sellers: sellers.flatMap(({ config }) => config.sellers),
    },
    dependencies: {
      ...first.dependencies,
      connect: async ({ nodeId }: { nodeId: string }) => {
        const found = sellers.find(
          ({ config }) => config.sellers[0]?.nodeId === nodeId,
        );
        assert.ok(found);
        return found.client;
      },
    },
  };
  const memory = createOptionRefusals();
  const snapshots = createSnapshotCache();
  assert.equal(
    await askThrough(every, snapshots, memory, 'unapplied', false),
    'undefined',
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

async function routedQuestion(
  t: TestContext,
  required: boolean,
  {
    second = 'free',
    gone = false,
  }: { second?: 'free' | 'paid'; gone?: boolean },
) {
  const setup = await routeSetup(t);
  const zero = { inputAtomicPerMtok: '0', outputAtomicPerMtok: '0' };
  const free = {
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
  const paid: string[] = [];
  const other = second === 'free' ? free : setup.first;
  const routed = portsFor(
    setup,
    {
      unresolved: async () => false,
      preflight: async () => {},
      checkChannel: async () => {},
      execute: async ({ offer }) => {
        paid.push(offer.nodeId);
        throw new Error('nothing is paid');
      },
      pinned: async () => IDLE,
      retired: async () => IDLE,
    },
    undefined,
    { selections: new Map(), sending: new Map() },
    [],
    {
      get sellers() {
        const asked = sent.length > 0;
        return [
          ...(gone && asked
            ? []
            : [{ nodeId: FIRST, quote: serving(free, FIRST, !asked) }]),
          { nodeId: SECOND, quote: serving(other, SECOND, true) },
        ];
      },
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
  return {
    sent,
    paid,
    run: router.execute(routed, AbortSignal.timeout(5000)),
  };
}

for (const required of [false, true])
  void test(`without an API key a free seller that refuses its ${required ? 'needed' : 'optional'} option does not stop the question`, async (t) => {
    const { sent, run } = await routedQuestion(t, required, {});
    assert.equal((await run).result.text, 'answer');
    assert.deepEqual(sent, [
      [FIRST, { temperature: 200_000 }],
      required ? [SECOND, { temperature: 200_000 }] : [FIRST, undefined],
    ]);
  });

for (const required of [false, true])
  void test(`a free question whose ${required ? 'needed' : 'optional'} option was refused is never paid`, async (t) => {
    const { sent, paid, run } = await routedQuestion(t, required, {
      second: 'paid',
      gone: true,
    });
    await assert.rejects(run);
    assert.deepEqual(paid, []);
    assert.deepEqual(sent, [[FIRST, { temperature: 200_000 }]]);
  });

void test('after a free seller refuses an option the question stays free and counts as sent', async () => {
  const { config, wire } = await selectionFixture();
  await wire.close();
  const retries = delegatedFreeResends(false);
  const refused = refusal();
  retries.onRefused?.(refused);
  assert.equal(retries.request(config.request).maxAtomic, '0');
  assert.equal(retries.failure(), refused);
  assert.equal(retries.takeFreeResend(), true);
  assert.equal(
    retries.selectionError(new PaidBuyerError(PAID_BUYER_CODES.UNAVAILABLE)),
    refused,
  );
  const busy = new UnsentSellerBusyError(SECOND);
  assert.equal(classifyPaidError(busy)?.neverSent, true);
  assert.equal(
    classifyPaidError(retries.selectionError(busy))?.neverSent,
    false,
  );
  retries.onRefused?.(refused);
  assert.equal(retries.onRefused, undefined);
});
