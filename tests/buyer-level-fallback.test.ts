import assert from 'node:assert/strict';
import test from 'node:test';

import { busyWait } from '@gyblos/buyer/busy-wait';
import {
  BUYER_SELECTION_CODES,
  ERROR_DIAGNOSTICS,
  SELLER_FAILURE_PHASES,
} from '@gyblos/buyer/constants';
import { FreeSelectionFailure } from '@gyblos/buyer/free-execution';
import { startFreeBuyerHttp } from '@gyblos/buyer/free-http';
import type { ChatResult } from '@gyblos/buyer/free-sse';
import { selectAtLevel } from '@gyblos/buyer/level-selection';
import { listingRenewal } from '@gyblos/buyer/listing-renewal';
import { routedRequest } from '@gyblos/buyer/model-routes';
import { raceControlOffers } from '@gyblos/buyer/offer-race';
import { referencePrices, routeScope } from '@gyblos/buyer/session-routing';
import { parseBuyerRoutingPolicy } from '@gyblos/core/buyer-routing';
import { SELLER_SELECTION_CODES } from '@gyblos/core/constants';
import type { SellerCandidate } from '@gyblos/core/seller-selection';
import {
  CONTROL_CODES,
  ENGINE_DONE_REASONS,
  REASONING_LEVELS,
  type ReasoningLevel,
} from '@gyblos/protocol/constants';
import type { SignedOfferV2 } from '@gyblos/protocol/control-types';

import { OPERATOR_TOKEN, operatorFetch } from './support/buyer-http-auth';
import {
  chosen,
  MODEL,
  nodeId,
  NOW,
  request,
  select,
  seller,
} from './support/seller-selection-fixture';

const { OFF, LOW, MEDIUM, HIGH } = REASONING_LEVELS;
const base = request({ reasoning: OFF });
const asking = (reasoning: ReasoningLevel) =>
  routedRequest(base, { selection: base.selection, maxTokens: 100, reasoning });

for (const [asked, onlyOff, withoutMedium, all] of [
  [OFF, OFF, OFF, OFF],
  [LOW, OFF, LOW, LOW],
  [MEDIUM, OFF, LOW, MEDIUM],
  [HIGH, OFF, HIGH, HIGH],
] as const)
  void test(`a request for ${asked} gets the closest lower level a seller lists`, () => {
    for (const [listed, used] of [
      [[OFF], onlyOff],
      [[OFF, LOW, HIGH], withoutMedium],
      [[OFF, LOW, MEDIUM, HIGH], all],
    ] as const) {
      const [candidate] = chosen(
        select([seller(1, { reasoning: [...listed] })], {
          request: asking(asked),
        }),
      );
      assert.equal(candidate?.reasoning, used);
      assert.equal(candidate?.downgrade, used !== asked);
    }
  });

void test('a level listed for a model whose tokens are recounted never displaces the sellers at off', () => {
  const modelId = 'qwen3-0.6b';
  const wanted = { ...asking(HIGH), selection: { ...MODEL, modelId } };
  const claims = seller(1, { modelId, reasoning: [OFF, HIGH] });
  const honest = seller(2, { modelId, reasoning: [OFF] });
  const picked = chosen(select([claims, honest], { request: wanted }));
  assert.deepEqual(
    picked.map((item) => item.reasoning),
    [OFF, OFF],
  );
});

void test('with only free prices allowed, a request for a level gets the free seller at off', () => {
  const priceCeilings = { inputAtomicPerMtok: '0', outputAtomicPerMtok: '0' };
  const sellers = [
    seller(1, { reasoning: [OFF, HIGH] }),
    seller(2, { reasoning: [OFF], input: '0', output: '0' }),
  ];
  const wanted = { ...asking(HIGH), priceCeilings };
  assert.deepEqual(
    chosen(select(sellers, { request: wanted })).map((item) => [
      item.nodeId,
      item.reasoning,
    ]),
    [[nodeId(2), OFF]],
  );
});

function candidate(
  id: string,
  reasoning: ReasoningLevel,
  downgrade = true,
): SellerCandidate {
  return {
    ...chosen(select([seller(1, { reasoning: [HIGH] })]))[0]!,
    nodeId: id,
    owner: id,
    reasoning,
    downgrade,
  };
}
const answers = (delays: Record<string, number | null>) => {
  return async (item: SellerCandidate) => {
    const ms = delays[item.nodeId];
    if (ms === null) throw new Error('refused');
    await new Promise((resolve) => setTimeout(resolve, ms));
    return { offer: {}, signature: '' } as SignedOfferV2;
  };
};

void test('the closest lower level wins the race over a faster lower one', async () => {
  const candidates = [
    candidate('exact', MEDIUM, false),
    candidate('low', LOW),
    candidate('off', OFF),
  ];
  const winner = await raceControlOffers(
    candidates,
    answers({ exact: null, low: 40, off: 1 }),
  );
  assert.equal(winner?.candidate.nodeId, 'low');
  const last = await raceControlOffers(
    candidates,
    answers({ exact: null, low: null, off: 1 }),
  );
  assert.equal(last?.candidate.nodeId, 'off');
});

void test('a conversation keeps its seller when every offer is at the same lower level', async () => {
  const candidates = [candidate('a', OFF), candidate('b', OFF)];
  const winner = await raceControlOffers(candidates, answers({ a: 1, b: 40 }), {
    preferred: 'b',
  });
  assert.equal(winner?.candidate.nodeId, 'b');
  const slow = await raceControlOffers(candidates, answers({ a: 1, b: 300 }), {
    preferred: 'b',
    preferMs: 30,
  });
  assert.equal(slow?.candidate.nodeId, 'a');
});

type Select = Parameters<typeof selectAtLevel>[0];
type Asked = Parameters<Select>[4];
const noOffer = () =>
  new FreeSelectionFailure({
    ok: false,
    code: BUYER_SELECTION_CODES.NO_OFFER,
  });
const noCandidates = () =>
  new FreeSelectionFailure({
    ok: false,
    code: SELLER_SELECTION_CODES.NO_CANDIDATES,
  });
const winnerAt = (reasoning: ReasoningLevel, price: string) => ({
  nodeId: 'seller',
  quote: {
    offer: {
      reasoning,
      prices: { inputAtomicPerMtok: price, outputAtomicPerMtok: price },
    },
  } as SignedOfferV2,
});
function selecting(
  answer: (
    asked: Asked,
    index: number,
  ) =>
    | ReturnType<typeof winnerAt>
    | Error
    | 'silent'
    | 'silent at off'
    | 'refused',
  options = {} as Parameters<Select>[1],
  failure = noOffer(),
) {
  const asked: Asked[] = [];
  const choose = selectAtLevel(async (...args) => {
    const [, reports, , , wanted] = args;
    asked.push(wanted);
    const result = answer(wanted, asked.length);
    if (typeof result === 'string') {
      reports.onSellerFailure?.({
        nodeId: 'silent',
        reasoning: result === 'silent at off' ? OFF : wanted.reasoning,
        ...(result === 'refused'
          ? {
              phase: SELLER_FAILURE_PHASES.QUOTE,
              code: CONTROL_CODES.TOOLS,
            }
          : {
              phase: SELLER_FAILURE_PHASES.TIMEOUT,
              code: ERROR_DIAGNOSTICS.TIMEOUT,
            }),
      });
      throw failure;
    }
    if (result instanceof Error) throw result;
    return result;
  });
  const run = (wanted: Asked, pinnedNodeId?: string) =>
    choose(
      { config: {} } as Parameters<Select>[0],
      options,
      new Set(),
      new AbortController().signal,
      wanted,
      pinnedNodeId ? { pinnedNodeId } : undefined,
    );
  return { asked, run };
}

void test('a silent seller at the requested level does not leave the request unanswered', async () => {
  const once = selecting((_wanted, index) =>
    index === 1 ? 'silent' : winnerAt(LOW, '5'),
  );
  assert.equal((await once.run(asking(HIGH))).quote.offer.reasoning, LOW);
  assert.deepEqual(
    once.asked.map((item) => item.reasoning),
    [HIGH, HIGH],
  );
  const always = selecting((wanted) =>
    wanted.reasoning === OFF ? winnerAt(OFF, '5') : 'silent',
  );
  assert.equal((await always.run(asking(HIGH))).quote.offer.reasoning, OFF);
  assert.deepEqual(
    always.asked.map((item) => [item.reasoning, item.lowestReasoning]),
    [
      [HIGH, OFF],
      [HIGH, OFF],
      [OFF, null],
    ],
  );
});

void test('a seller at its requests-per-minute limit does not cancel the fallback of a silent one', async () => {
  const wait = busyWait(parseBuyerRoutingPolicy(undefined));
  const limited = new FreeSelectionFailure({
    ok: false,
    code: SELLER_SELECTION_CODES.RATE_LIMITED,
    cooldownUntil: NOW,
  });
  const answered = selecting(
    (wanted) => {
      if (wanted.reasoning === OFF) return winnerAt(OFF, '5');
      wait.limited(30_000);
      return 'silent';
    },
    { renewal: listingRenewal(1, wait) } as Parameters<Select>[1],
    limited,
  );
  assert.equal((await answered.run(asking(HIGH))).quote.offer.reasoning, OFF);
  assert.equal(answered.asked.length, 3);
  assert.equal(wait.open(), false);
  const alone = selecting(() => limited);
  await assert.rejects(alone.run(asking(HIGH)), (error) => error === limited);
  assert.equal(alone.asked.length, 2);
  const free = selecting((wanted) =>
    wanted.reasoning === OFF ? winnerAt(OFF, '0') : limited,
  );
  assert.equal((await free.run(asking(HIGH))).quote.offer.reasoning, OFF);
});

void test('when the sellers at a level all refuse, the request is asked once at off', async () => {
  const refused = selecting((wanted) =>
    wanted.reasoning === OFF ? winnerAt(OFF, '5') : 'refused',
  );
  assert.equal((await refused.run(asking(HIGH))).quote.offer.reasoning, OFF);
  assert.deepEqual(
    refused.asked.map((item) => [item.reasoning, item.lowestReasoning]),
    [
      [HIGH, OFF],
      [OFF, null],
    ],
  );
  const failure = noOffer();
  for (const later of ['silent at off', noOffer(), noCandidates()] as const) {
    const none = selecting(
      (wanted) => (wanted.reasoning === OFF ? later : 'refused'),
      undefined,
      failure,
    );
    await assert.rejects(none.run(asking(HIGH)), (error) => error === failure);
    assert.equal(none.asked.length, 2);
  }
});

void test('a refusal at off, a pinned seller or a request without a level is never asked twice', async () => {
  for (const [wanted, pin, answer] of [
    [asking(HIGH), undefined, noOffer()],
    [asking(HIGH), 'silent', 'silent'],
    [asking(HIGH), 'refused', 'refused'],
    [asking(OFF), undefined, 'silent'],
    [asking(HIGH), undefined, 'silent at off'],
  ] as const) {
    const once = selecting(() => answer);
    await assert.rejects(once.run(wanted, pin), FreeSelectionFailure);
    assert.equal(once.asked.length, 1);
  }
});

void test('a repeated selection that finds no seller keeps the first failure', async () => {
  for (const code of [
    SELLER_SELECTION_CODES.NO_CANDIDATES,
    SELLER_SELECTION_CODES.LEVEL_UNSUPPORTED,
  ]) {
    const gone = selecting((_wanted, index) =>
      index === 1 ? 'silent' : new FreeSelectionFailure({ ok: false, code }),
    );
    await assert.rejects(
      gone.run(asking(HIGH)),
      (error: unknown) =>
        error instanceof FreeSelectionFailure &&
        error.decision.code === BUYER_SELECTION_CODES.NO_OFFER,
    );
    assert.equal(gone.asked.length, 2);
  }
});

void test('a promotion that makes a paid level free is asked again at off, the only free level', async () => {
  const promo = selecting((wanted) => winnerAt(wanted.reasoning, '0'));
  assert.equal((await promo.run(asking(HIGH))).quote.offer.reasoning, OFF);
  assert.deepEqual(
    promo.asked.map((item) => item.reasoning),
    [HIGH, OFF],
  );
});

void test('requests at different levels share the price of one listing', () => {
  assert.equal(routeScope(asking(HIGH)).key, routeScope(asking(OFF)).key);
  const { catalog } = seller(1, { reasoning: [OFF, LOW] });
  assert.deepEqual(
    referencePrices(catalog, asking(HIGH), NOW),
    referencePrices(catalog, asking(OFF), NOW),
  );
  assert.ok(referencePrices(catalog, asking(HIGH), NOW));
  assert.equal(catalog.nodeId, nodeId(1));
});

const FIELD = 'gyblos_reasoning_level';
for (const [path, fields] of [
  ['chat/completions', {}],
  ['messages', { max_tokens: 100 }],
  ['responses', {}],
] as const)
  void test(`${path} reports the level used when the request names one`, async (t) => {
    let level: ReasoningLevel | undefined;
    const answer = (): ChatResult => ({
      text: 'answer',
      finishReason: ENGINE_DONE_REASONS.STOP,
      usage: { inputTokens: 2, outputTokens: 3 },
      ...(level && { reasoningLevel: level }),
    });
    const server = await startFreeBuyerHttp(
      async () => answer(),
      { selection: base.selection, maxTokens: 100 },
      {
        port: 0,
        token: OPERATOR_TOKEN,
        stream: async (_input, _signal, emit) => {
          await emit('answer');
          return answer();
        },
      },
    );
    t.after(server.close);
    const ask = async (stream: boolean, effort?: string) => {
      const response = await operatorFetch(new URL(`/v1/${path}`, server.url), {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          model: base.selection.modelId,
          stream,
          ...fields,
          ...(path === 'responses'
            ? { input: 'hello' }
            : { messages: [{ role: 'user', content: 'hello' }] }),
          ...(effort &&
            (path === 'messages'
              ? { output_config: { effort } }
              : { reasoning: { effort } })),
        }),
      });
      const body = await response.text();
      assert.equal(response.status, 200, body);
      return new RegExp(`"${FIELD}":"(\\w+)"`).exec(body)?.[1];
    };
    for (const stream of [false, true]) {
      level = LOW;
      assert.equal(await ask(stream, 'medium'), LOW);
      assert.equal(await ask(stream), undefined);
      level = undefined;
      assert.equal(await ask(stream, 'high'), OFF);
    }
  });
