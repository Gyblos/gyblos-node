// The context a buyer announces for a model: the smallest of what the sellers it could use list
// (configured ones at its own prices, open-index ones for free), so a prompt sized to it fits whichever
// is chosen. Agents read it from /v1/models; one read per route serves a short period.
import assert from 'node:assert/strict';
import test from 'node:test';

import { parseBuyerRoutingPolicy } from '@gyblos/core/buyer-routing';
import {
  announcedContext,
  listedContexts,
  listedFree,
} from '@gyblos/core/seller-selection';
import { BATCH_CHANNEL } from '@gyblos/protocol/batch-channel';
import { REASONING_LEVELS } from '@gyblos/protocol/constants';

import {
  cachedRouteContext,
  routeLimits,
  routeReach,
  type RouteLimits,
} from '../packages/buyer/src/free-context';
import { startFreeBuyerHttp } from '../packages/buyer/src/free-http';
import type { ModelRoute } from '../packages/buyer/src/model-routes';
import { OPERATOR_TOKEN, operatorFetch } from './support/buyer-http-auth';
import {
  MODEL,
  nodeId,
  NOW,
  request,
  seller,
} from './support/seller-selection-fixture';

const FOUND: RouteLimits = { contextTokens: 16_384, paidOnly: false };

void test('listed contexts are those of eligible sellers of the model, cooldown aside', () => {
  const sellers = [
    seller(1, { contextTokens: 32_768 }),
    seller(2, { contextTokens: 16_384 }),
    // Not counted: another model, an expired presence, a price above the ceiling.
    seller(3, { contextTokens: 2048, modelId: 'other-model' }),
    seller(4, { contextTokens: 2048, presence: 'stale' }),
    seller(5, { contextTokens: 2048, input: '1000' }),
  ];
  assert.deepEqual(
    listedContexts({ request: request(), sellers, now: NOW }),
    [32_768, 16_384],
  );
  assert.deepEqual(
    listedContexts({ request: request(), sellers: [sellers[2]!], now: NOW }),
    [],
  );
});

void test('the announced context is the smallest listed', () => {
  assert.equal(announcedContext([]), undefined);
  assert.equal(announcedContext([131_072, 8192, 16_384]), 8192);
});

void test('a paid buyer announces the context of its paid sellers, with open free sellers counted at zero price', () => {
  const paid = seller(1, { contextTokens: 8192 });
  const openFree = seller(2, {
    contextTokens: 131_072,
    input: '0',
    output: '0',
  });
  const openPaid = seller(3, { contextTokens: 4096 });
  const sellers = [paid, openFree, openPaid];
  const configured = new Set([nodeId(1)]);
  assert.equal(
    routeLimits({
      request: request(),
      sellers,
      configured,
      open: true,
      paidAuto: true,
      now: NOW,
    })?.contextTokens,
    4096,
  );
  // Paid sellers only: their context, not left out because a free request would not reach them.
  assert.equal(
    routeLimits({
      request: request(),
      sellers: [paid],
      configured,
      open: false,
      now: NOW,
    })?.contextTokens,
    8192,
  );
  // With open discovery, a free seller the index lists can also serve; an open paid one cannot.
  assert.equal(
    routeLimits({
      request: request(),
      sellers,
      configured,
      open: true,
      now: NOW,
    })?.contextTokens,
    8192,
  );
  assert.equal(
    routeLimits({
      request: request(),
      sellers: [openFree, openPaid],
      configured: new Set(),
      open: true,
      now: NOW,
    })?.contextTokens,
    131_072,
  );
});

void test('a route is paid only when no seller the buyer could reach lists it free', () => {
  const paid = seller(1, { contextTokens: 8192 });
  const openFree = seller(2, {
    contextTokens: 16_384,
    input: '0',
    output: '0',
  });
  assert.equal(
    listedFree({ request: request(), sellers: [paid], now: NOW }),
    false,
  );
  assert.equal(
    listedFree({
      request: request({ reasoning: REASONING_LEVELS.OFF }),
      sellers: [openFree],
      now: NOW,
    }),
    true,
  );
  const limits = (sellers: ReturnType<typeof seller>[], open: boolean) =>
    routeLimits({
      request: request(),
      sellers,
      configured: new Set([nodeId(1)]),
      open,
      now: NOW,
    });
  assert.deepEqual(limits([paid], false), {
    contextTokens: 8192,
    reasoning: [REASONING_LEVELS.OFF, REASONING_LEVELS.HIGH],
    paidOnly: true,
  });
  assert.deepEqual(limits([paid, openFree], true), {
    contextTokens: 8192,
    reasoning: [REASONING_LEVELS.OFF, REASONING_LEVELS.HIGH],
    paidOnly: false,
  });
  assert.deepEqual(limits([paid, openFree], false), {
    contextTokens: 8192,
    reasoning: [REASONING_LEVELS.OFF, REASONING_LEVELS.HIGH],
    paidOnly: true,
  });
  assert.equal(limits([], true), undefined);
  assert.deepEqual(
    routeLimits({
      request: request(),
      sellers: [paid, openFree],
      configured: new Set([nodeId(1), nodeId(2)]),
      open: true,
      pinned: nodeId(1),
      now: NOW,
    }),
    {
      contextTokens: 8192,
      reasoning: [REASONING_LEVELS.OFF, REASONING_LEVELS.HIGH],
      paidOnly: true,
    },
  );
});

void test('a pin that may fall back announces the smallest context among the replacements its router admits', () => {
  const pin = seller(1, { contextTokens: 32_768 });
  const replacement = seller(2, { contextTokens: 16_384 });
  const pricier = seller(3, { contextTokens: 8192, input: '5' });
  const indexed = seller(4, { contextTokens: 4096 });
  const limits = (fallback?: object) =>
    routeLimits({
      request: request(),
      sellers: [pin, replacement, pricier, indexed],
      configured: new Set([nodeId(1), nodeId(2), nodeId(3)]),
      open: true,
      pinned: nodeId(1),
      fallback:
        fallback === undefined ? undefined : parseBuyerRoutingPolicy(fallback),
      now: NOW,
    });
  const reroute = { onBusy: 'reroute', allowPinnedFallback: true };
  assert.deepEqual(limits(), {
    contextTokens: 32_768,
    reasoning: [REASONING_LEVELS.OFF, REASONING_LEVELS.HIGH],
    paidOnly: true,
  });
  assert.deepEqual(limits(reroute), {
    contextTokens: 16_384,
    reasoning: [REASONING_LEVELS.OFF, REASONING_LEVELS.HIGH],
    paidOnly: true,
  });
  assert.deepEqual(limits({ ...reroute, allowHigherPriceFallback: true }), {
    contextTokens: 8192,
    reasoning: [REASONING_LEVELS.OFF, REASONING_LEVELS.HIGH],
    paidOnly: true,
  });
});

void test('a route reaches index sellers and pin replacements only where its request path does', () => {
  const discovery = { baseUrl: 'https://index.test', maxPages: 1 };
  const session = {
    depositAtomic: '1000000',
    lifetimeMs: 3_600_000,
    withdrawDelaySeconds: 60,
  };
  const reroute = parseBuyerRoutingPolicy({
    onBusy: 'reroute',
    allowPinnedFallback: true,
  });
  const reach = (config: Parameters<typeof routeReach>[0]) =>
    routeReach(config);
  assert.deepEqual(reach({ discovery: { ...discovery, open: true } }), {
    open: true,
    fallback: undefined,
  });
  assert.deepEqual(
    reach({ discovery: { ...discovery, open: true }, session }),
    { open: false, fallback: undefined },
  );
  assert.deepEqual(
    reach({
      discovery: { ...discovery, open: true, paidAuto: true },
      session,
      routing: reroute,
    }),
    { open: true, fallback: reroute },
  );
  assert.deepEqual(reach({ session, routing: reroute }), {
    open: false,
    fallback: reroute,
  });
  assert.deepEqual(
    reach({
      session,
      routing: parseBuyerRoutingPolicy({
        onBusy: 'wait',
        allowPinnedFallback: true,
      }),
    }),
    { open: false, fallback: undefined },
  );
});

void test('a route context is computed once per period and shared by requests that arrive together', async () => {
  let clock = NOW;
  let calls = 0;
  let finish: (value: RouteLimits) => void = () => undefined;
  const context = cachedRouteContext(
    () => {
      calls++;
      return new Promise<RouteLimits>((resolve) => (finish = resolve));
    },
    { ttlMs: 30_000, timeoutMs: 4000, now: () => clock },
  );
  const route = { selection: MODEL, maxTokens: 100 };
  const signal = new AbortController().signal;
  const first = context(route, signal);
  const second = context(route, signal);
  finish(FOUND);
  assert.deepEqual(await Promise.all([first, second]), [FOUND, FOUND]);
  assert.equal(await context(route, signal), FOUND);
  assert.equal(calls, 1);
  // Another route is its own entry; after the period the route is read again.
  void context({ selection: MODEL, maxTokens: 200 }, signal);
  assert.equal(calls, 2);
  clock += 30_000;
  void context(route, signal);
  assert.equal(calls, 3);
});

void test('a caller that gives up does not stop the shared read, and a read that found nothing is retried', async () => {
  let calls = 0;
  const context = cachedRouteContext(
    async () => {
      calls++;
      if (calls === 1) throw new Error('sellers unreachable');
      return FOUND;
    },
    { ttlMs: 30_000, timeoutMs: 4000, now: () => NOW },
  );
  const route = { selection: MODEL, maxTokens: 100 };
  assert.equal(await context(route, new AbortController().signal), undefined);
  const leaving = new AbortController();
  leaving.abort();
  assert.equal(await context(route, leaving.signal), undefined);
  assert.equal(await context(route, new AbortController().signal), FOUND);
  assert.equal(await context(route, new AbortController().signal), FOUND);
  assert.equal(calls, 2);
});

void test('/v1/models adds context_length when the buyer knows it, and omits it when it does not', async () => {
  const known = new Map<string, RouteLimits>([
    [
      'small',
      {
        contextTokens: 16_384,
        paidOnly: false,
        reasoning: [REASONING_LEVELS.OFF, REASONING_LEVELS.HIGH],
      },
    ],
  ]);
  const asked: string[] = [];
  const models: ModelRoute[] = [
    { id: 'small', aliases: [], selection: MODEL, maxTokens: 100 },
    {
      id: 'unknown',
      aliases: [],
      selection: { ...MODEL, modelId: 'other' },
      maxTokens: 200,
    },
  ];
  const server = await startFreeBuyerHttp(
    async () => {
      throw new Error('no chat in this test');
    },
    {
      selection: MODEL,
      maxTokens: 100,
      models,
      contextTokens: async (route) => {
        asked.push(route.id);
        return known.get(route.id);
      },
    },
    { port: 0, token: OPERATOR_TOKEN },
  );
  try {
    const url = server.url.replace(/\/v1\/chat\/completions$/, '/v1/models');
    const list = await (await operatorFetch(url)).json();
    assert.deepEqual(
      list.data.map((row: Record<string, unknown>) => [
        row.id,
        row.max_output_tokens,
        row.context_length,
      ]),
      [
        ['small', 100, 16_384],
        ['unknown', 200, undefined],
      ],
    );
    assert.deepEqual(list.data[0].reasoning_levels, ['off', 'high']);
    assert.deepEqual(asked.sort(), ['small', 'unknown']);
  } finally {
    await server.close();
  }
});

void test('/v1/models still answers when finding the context fails', async () => {
  const server = await startFreeBuyerHttp(
    async () => {
      throw new Error('no chat in this test');
    },
    {
      selection: MODEL,
      maxTokens: 100,
      contextTokens: async () => {
        throw new Error('sellers unreachable');
      },
    },
    { port: 0, token: OPERATOR_TOKEN },
  );
  try {
    const url = server.url.replace(/\/v1\/chat\/completions$/, '/v1/models');
    const response = await operatorFetch(url);
    assert.equal(response.status, 200);
    const list = await response.json();
    assert.equal(list.data[0].id, MODEL.modelId);
    assert.equal('context_length' in list.data[0], false);
  } finally {
    await server.close();
  }
});

void test('/v1/models reports the paid session bound for a route only a paid session can serve', async () => {
  const above = BATCH_CHANNEL.maxOutputTokens * 2;
  const limits = new Map([
    ['paid', { contextTokens: 131_072, paidOnly: true }],
    ['free', { contextTokens: 131_072, paidOnly: false }],
  ]);
  const models: ModelRoute[] = ['paid', 'free', 'unknown'].map((id) => ({
    id,
    aliases: [],
    selection: { ...MODEL, modelId: id },
    maxTokens: above,
  }));
  const server = await startFreeBuyerHttp(
    async () => {
      throw new Error('no chat in this test');
    },
    {
      selection: MODEL,
      maxTokens: above,
      models,
      contextTokens: async (route) => limits.get(route.id),
    },
    { port: 0, token: OPERATOR_TOKEN },
  );
  try {
    const url = server.url.replace(/\/v1\/chat\/completions$/, '/v1/models');
    const list = await (await operatorFetch(url)).json();
    assert.deepEqual(
      list.data.map((row: Record<string, unknown>) => [
        row.id,
        row.max_output_tokens,
      ]),
      [
        ['paid', BATCH_CHANNEL.maxOutputTokens],
        ['free', above],
        ['unknown', above],
      ],
    );
  } finally {
    await server.close();
  }
});

void test('model levels include only reachable offers within price limits', () => {
  const limits = routeLimits({
    request: request(),
    sellers: [
      seller(1, { reasoning: [REASONING_LEVELS.HIGH] }),
      seller(2, { reasoning: [REASONING_LEVELS.MEDIUM], input: '1000' }),
    ],
    configured: new Set([nodeId(1), nodeId(2)]),
    open: false,
    now: NOW,
  });
  assert.deepEqual(limits?.reasoning, ['high']);
});

void test('free discovery never advertises paid reasoning or a free non-off level', () => {
  const free = seller(1, { input: '0', output: '0' });
  const paid = seller(2);
  const input = {
    request: request(),
    sellers: [free, paid],
    configured: new Set<string>(),
    open: true,
    now: NOW,
  };
  assert.deepEqual(routeLimits(input)?.reasoning, ['off']);
  assert.deepEqual(routeLimits({ ...input, paidAuto: true })?.reasoning, [
    'off',
    'high',
  ]);
  assert.equal(
    routeLimits({
      ...input,
      sellers: [
        seller(3, {
          input: '0',
          output: '0',
          reasoning: [REASONING_LEVELS.HIGH],
        }),
      ],
    }),
    undefined,
  );
});
