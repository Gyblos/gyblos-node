import assert from 'node:assert/strict';
import { test, type TestContext } from 'node:test';

import { BUYER_SELECTION_CODES } from '@gyblos/buyer/constants';
import { LONG_ANSWER } from '@gyblos/buyer/long-answer-constants';
import { createOptionRefusals } from '@gyblos/buyer/option-refusals';
import { selectVerifiedBuyerQuote } from '@gyblos/buyer/selection';
import {
  createSnapshotCache,
  rememberedFor,
} from '@gyblos/buyer/selection-cache';
import {
  ENGINE_DONE_REASONS,
  REQUEST_OPTIONS,
  type RequestOption,
} from '@gyblos/protocol/constants';
import type { ControlService } from '@gyblos/transport-iroh/control-server';

import { selectionFixture } from './support/buyer-selection';

const { TEMPERATURE, SEED } = REQUEST_OPTIONS;
type Asked = { options?: readonly string[] };
type Failure = { nodeId: string; code: string; retryAt?: number };

function beforeOptions(service: ControlService): ControlService {
  return {
    ...service,
    respond(value, peer, signal) {
      const query = value as { params?: Record<string, unknown> };
      if (!query.params || !Object.hasOwn(query.params, 'options'))
        return service.respond(value, peer, signal);
      const { options, ...params } = query.params;
      return service.respond(
        { ...query, params: { ...params, unknownKey: options } },
        peer,
        signal,
      );
    },
  };
}

async function seller(
  t: TestContext,
  served: readonly RequestOption[] | undefined,
  {
    older = false,
    delayMs = 0,
    listed,
  }: { older?: boolean; delayMs?: number; listed?: { modelId: string } } = {},
) {
  const run = await selectionFixture(
    true,
    (context) => ({
      ...context,
      models: context.models.map((model) => ({
        ...model,
        ...(served && { options: served }),
      })),
    }),
    older ? beforeOptions : undefined,
    listed,
  );
  t.after(() => run.wire.close());
  const asked: Asked[] = [];
  const request = run.client.requestOffer.bind(run.client);
  run.client.requestOffer = async (...args) => {
    asked.push(args[0]);
    if (delayMs) await new Promise((resolve) => setTimeout(resolve, delayMs));
    return request(...args);
  };
  return { ...run, asked, nodeId: run.config.sellers[0]!.nodeId };
}
type Seller = Awaited<ReturnType<typeof seller>>;

function buyer(
  sellers: readonly Seller[],
  pinnedNodeId?: string,
  connectMs: number[] = [],
  optionRefusals = createOptionRefusals(),
) {
  const [first] = sellers;
  assert.ok(first);
  const failures: Failure[] = [];
  const snapshots = createSnapshotCache();
  const dependencies = {
    ...first.dependencies,
    optionRefusals,
    snapshots,
    onSellerFailure: (failure: Failure) => void failures.push(failure),
    connect: async ({ nodeId }: { nodeId: string }) => {
      const found = sellers.find((item) => item.nodeId === nodeId);
      assert.ok(found);
      const wait = connectMs.shift();
      if (wait) await new Promise((resolve) => setTimeout(resolve, wait));
      return found.client;
    },
  };
  return {
    failures,
    stats: dependencies.stats,
    ask: (
      wanted: readonly RequestOption[],
      required: readonly RequestOption[] = [],
      previousSeller?: string,
    ) =>
      selectVerifiedBuyerQuote(
        {
          ...first.config,
          sellers: sellers.flatMap((item) => item.config.sellers),
          ...(pinnedNodeId && { pinnedNodeId }),
          ...(previousSeller && { previousSeller }),
          request: {
            ...first.config.request,
            ...(wanted.length && { optionNeeds: { wanted, required } }),
          },
        },
        dependencies,
      ),
  };
}
type Decision = Awaited<ReturnType<ReturnType<typeof buyer>['ask']>>;
const winnerOf = (result: Decision) =>
  result.ok ? result.winner.candidate.nodeId : undefined;
const detailOf = (result: Decision) =>
  'detail' in result ? result.detail : undefined;

void test('the seller that applies the option wins over a faster one that does not', async (t) => {
  const plain = await seller(t, undefined);
  const able = await seller(t, [TEMPERATURE], { delayMs: 50 });
  const { ask, failures } = buyer([plain, able]);
  const result = await ask([TEMPERATURE]);
  assert.equal(winnerOf(result), able.nodeId);
  assert.ok(result.ok);
  assert.deepEqual(result.winner.quote.offer.options, [TEMPERATURE]);
  assert.deepEqual(failures, []);
});

void test('an optional option never leaves a question without a seller', async (t) => {
  const plain = await seller(t, undefined);
  const { ask, failures, stats } = buyer([plain]);
  const result = await ask([TEMPERATURE]);
  assert.equal(winnerOf(result), plain.nodeId);
  assert.ok(result.ok);
  assert.equal(result.winner.quote.offer.options, undefined);
  assert.deepEqual(failures, []);
  assert.equal(stats.get(plain.nodeId)?.cooldownUntil ?? null, null);
  await ask([TEMPERATURE]);
  assert.deepEqual(
    plain.asked.map(({ options }) => options),
    [[TEMPERATURE], undefined],
  );
});

void test('a seller from before options is asked again without them and stays available', async (t) => {
  const old = await seller(t, undefined, { older: true });
  const { ask, failures, stats } = buyer([old]);
  assert.equal(winnerOf(await ask([TEMPERATURE])), old.nodeId);
  assert.deepEqual(
    old.asked.map(({ options }) => options),
    [[TEMPERATURE], undefined],
  );
  assert.deepEqual(failures, []);
  assert.equal(stats.get(old.nodeId)?.failures ?? 0, 0);
  await ask([TEMPERATURE]);
  assert.equal(old.asked.at(-1)?.options, undefined);
  assert.equal(old.asked.length, 3);
});

void test('a needed option passes over the sellers that do not apply it, without cooling them down', async (t) => {
  const old = await seller(t, undefined, { older: true });
  const plain = await seller(t, [SEED]);
  const able = await seller(t, [SEED, TEMPERATURE], { delayMs: 50 });
  const { ask, failures, stats } = buyer([old, plain, able]);
  assert.equal(winnerOf(await ask([TEMPERATURE], [TEMPERATURE])), able.nodeId);
  for (const { nodeId } of [old, plain])
    assert.equal(stats.get(nodeId)?.cooldownUntil ?? null, null);
  assert.ok(
    failures.every(({ code }) => code === BUYER_SELECTION_CODES.OPTIONS),
  );
  assert.ok([old.nodeId, plain.nodeId].includes(winnerOf(await ask([])) ?? ''));
});

void test('a needed option is looked for beyond the first sellers asked', async (t) => {
  const plain = await Promise.all(
    Array.from({ length: 4 }, () => seller(t, undefined)),
  );
  const able = await seller(t, [TEMPERATURE]);
  const { ask } = buyer([...plain, able]);
  assert.equal(winnerOf(await ask([TEMPERATURE], [TEMPERATURE])), able.nodeId);
});

void test('without a seller that applies a needed option the reason says so', async (t) => {
  const plain = await seller(t, undefined);
  const { ask, stats } = buyer([plain]);
  const refused = {
    ok: false,
    code: BUYER_SELECTION_CODES.NO_OFFER,
    detail:
      'no seller you can use right now applies temperature or top_p for this model',
  };
  assert.deepEqual(await ask([TEMPERATURE], [TEMPERATURE]), refused);
  assert.deepEqual(await ask([TEMPERATURE], [TEMPERATURE]), refused);
  assert.equal(plain.asked.length, 1);
  assert.equal(stats.get(plain.nodeId)?.cooldownUntil ?? null, null);
  assert.equal(winnerOf(await ask([])), plain.nodeId);
});

void test('without a seller that offers one tool call at a time the reason names it', async (t) => {
  const { PARALLEL_TOOL_CALLS } = REQUEST_OPTIONS;
  const old = await seller(t, undefined);
  const both = [TEMPERATURE, PARALLEL_TOOL_CALLS];
  const reason = async (pinned?: string) =>
    detailOf(await buyer([old], pinned).ask(both, [PARALLEL_TOOL_CALLS]));
  assert.equal(
    await reason(),
    'no seller you can use right now offers one tool call at a time for this model',
  );
  assert.equal(
    await reason(old.nodeId),
    'this seller does not offer one tool call at a time for this model',
  );
});

void test('without a seller that offers JSON output the reason says so, alone or with tools', async (t) => {
  const { JSON_OBJECT, JSON_SCHEMA, JSON_WITH_TOOLS } = REQUEST_OPTIONS;
  const alone = await seller(t, [JSON_SCHEMA]);
  const reason = async (
    from: Seller,
    names: readonly RequestOption[],
    pinned?: string,
  ) => detailOf(await buyer([from], pinned).ask(names, names));
  for (const name of [JSON_OBJECT, JSON_SCHEMA]) {
    const plain = await seller(t, undefined);
    assert.equal(
      await reason(plain, [name]),
      'no seller you can use right now offers JSON output for this model',
    );
    assert.equal(
      await reason(plain, [name], plain.nodeId),
      "this seller can't give JSON output for this model right now",
    );
  }
  const both = [JSON_SCHEMA, JSON_WITH_TOOLS];
  assert.equal(
    await reason(alone, both),
    'no seller you can use right now offers JSON output together with tools for this model',
  );
  assert.equal(
    await reason(alone, both, alone.nodeId),
    "this seller can't give JSON output together with tools for this model right now",
  );
  assert.equal(await reason(alone, [JSON_SCHEMA]), undefined);
});

void test('a seller whose JSON answer was not JSON is passed over for JSON only', async (t) => {
  const { JSON_OBJECT, JSON_SCHEMA } = REQUEST_OPTIONS;
  const served = [TEMPERATURE, JSON_OBJECT, JSON_SCHEMA];
  const broken = await seller(t, served);
  const other = await seller(t, served, { delayMs: 200 });
  const { brokenJson, optionRefusals } = rememberedFor({});
  const { ask } = buyer([broken, other], undefined, [], optionRefusals);
  const json = [JSON_OBJECT];
  assert.equal(winnerOf(await ask(json, json)), broken.nodeId);
  brokenJson.note(
    broken.nodeId,
    { options: { response_format: { type: JSON_OBJECT } } },
    { text: 'sorry', finishReason: ENGINE_DONE_REASONS.STOP },
  );
  assert.equal(winnerOf(await ask(json, json)), other.nodeId);
  assert.equal(winnerOf(await ask([JSON_SCHEMA], [JSON_SCHEMA])), other.nodeId);
  const only = buyer([broken], undefined, [], optionRefusals);
  assert.equal(
    detailOf(await only.ask(json, json)),
    'no seller you can use right now offers JSON output for this model',
  );
  assert.equal(winnerOf(await ask([TEMPERATURE])), broken.nodeId);
  assert.equal(winnerOf(await ask([])), broken.nodeId);
});

void test('two questions at once never take an offer without the option they need', async (t) => {
  const old = await seller(t, undefined, { older: true });
  const { ask } = buyer([old], undefined, [0, 0, 100]);
  assert.equal(winnerOf(await ask([])), old.nodeId);
  const results = await Promise.all(
    [1, 2].map(() => ask([TEMPERATURE], [TEMPERATURE])),
  );
  assert.deepEqual(results.map(winnerOf), [undefined, undefined]);
});

void test('a chosen seller that does not apply a needed option is named as the reason', async (t) => {
  const plain = await seller(t, undefined);
  const able = await seller(t, [TEMPERATURE]);
  const { ask } = buyer([plain, able], plain.nodeId);
  assert.deepEqual(await ask([TEMPERATURE], [TEMPERATURE]), {
    ok: false,
    code: BUYER_SELECTION_CODES.NO_OFFER,
    detail: 'this seller does not apply temperature or top_p for this model',
  });
  assert.equal(able.asked.length, 0);
});

void test('a refusal is remembered for ten minutes, for that seller, model and option', () => {
  const memory = createOptionRefusals();
  const model = { modelId: 'synthetic', variant: null, quantization: null };
  const names = [TEMPERATURE, SEED];
  memory.add('seller', model, [TEMPERATURE], 0);
  const refused = (now: number, nodeId = 'seller', modelId = model.modelId) =>
    memory.refused(nodeId, { ...model, modelId }, names, now);
  assert.deepEqual(refused(LONG_ANSWER.refusalMs - 1), [TEMPERATURE]);
  assert.deepEqual(refused(LONG_ANSWER.refusalMs), []);
  assert.deepEqual(refused(0, 'another'), []);
  assert.deepEqual(refused(0, 'seller', 'another'), []);
});

for (const [list, kept] of [
  ['doubt', undefined],
  ['defer', [TEMPERATURE]],
] as const)
  void test(`a seller that refused an option goes last for it, and is still asked when it is the only one (${list})`, async (t) => {
    const doubted = await seller(t, [TEMPERATURE]);
    const other = await seller(t, [TEMPERATURE], { delayMs: 200 });
    const memory = createOptionRefusals();
    const now = doubted.dependencies.now();
    const { selection } = doubted.config.request;
    memory[list](doubted.nodeId, selection, [TEMPERATURE], now);
    const needed = [[TEMPERATURE], [TEMPERATURE]] as const;
    const both = buyer([doubted, other], undefined, [], memory);
    assert.equal(winnerOf(await both.ask(...needed)), other.nodeId);
    assert.equal(winnerOf(await both.ask([])), doubted.nodeId);
    const alone = buyer([doubted], undefined, [], memory);
    assert.equal(winnerOf(await alone.ask(...needed)), doubted.nodeId);
    assert.deepEqual(doubted.asked.at(-1)?.options, [TEMPERATURE]);
    assert.equal(winnerOf(await alone.ask([TEMPERATURE])), doubted.nodeId);
    assert.deepEqual(doubted.asked.at(-1)?.options, kept);
  });

void test('when the seller that applies an optional option is gone, another one answers', async (t) => {
  const plain = await seller(t, undefined);
  const able = await seller(t, [TEMPERATURE]);
  const { ask } = buyer([plain, able]);
  assert.equal(winnerOf(await ask([TEMPERATURE])), able.nodeId);
  able.client.requestOffer = async () => {
    throw new Error('gone');
  };
  assert.equal(winnerOf(await ask([TEMPERATURE])), plain.nodeId);
});

void test('without a seller that applies an optional option the conversation stays with its seller', async (t) => {
  const previous = await seller(t, undefined, { delayMs: 50 });
  const others = await Promise.all(
    Array.from({ length: 6 }, () => seller(t, undefined)),
  );
  const { ask } = buyer([previous, ...others]);
  const winners: (string | undefined)[] = [];
  for (let asked = 0; asked < 3; asked++)
    winners.push(winnerOf(await ask([TEMPERATURE], [], previous.nodeId)));
  assert.deepEqual(winners, Array(3).fill(previous.nodeId));
});

void test('a silent previous seller is not asked alone when no other one can apply the option', async (t) => {
  const previous = await seller(t, undefined);
  const plain = await seller(t, undefined);
  const unrelated = await seller(t, undefined, {
    listed: { modelId: 'another-model' },
  });
  const memory = createOptionRefusals();
  const { selection } = previous.config.request;
  for (const { nodeId } of [previous, plain])
    memory.add(nodeId, selection, [TEMPERATURE], previous.dependencies.now());
  const askedMeanwhile: number[] = [];
  previous.client.requestOffer = (_params, signal) =>
    new Promise((_resolve, reject) => {
      signal?.addEventListener('abort', () => {
        askedMeanwhile.push(plain.asked.length);
        reject(new Error('silent'));
      });
    });
  const { ask } = buyer([previous, plain, unrelated], undefined, [], memory);
  const result = await ask([TEMPERATURE], [], previous.nodeId);
  assert.equal(winnerOf(result), plain.nodeId);
  assert.deepEqual(askedMeanwhile, [1]);
});

void test('a conversation moves once to the seller that applies its optional option', async (t) => {
  const previous = await seller(t, undefined);
  const able = await seller(t, [TEMPERATURE], { delayMs: 50 });
  const { ask } = buyer([previous, able]);
  const first = winnerOf(await ask([TEMPERATURE], [], previous.nodeId));
  assert.equal(first, able.nodeId);
  assert.equal(winnerOf(await ask([TEMPERATURE], [], first)), able.nodeId);
});

void test('a question without options asks for none', async (t) => {
  const able = await seller(t, [TEMPERATURE]);
  const { ask } = buyer([able]);
  const result = await ask([]);
  assert.ok(result.ok);
  assert.equal(Object.hasOwn(able.asked[0] ?? {}, 'options'), false);
  assert.equal(result.winner.quote.offer.options, undefined);
});
