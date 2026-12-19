// The openai engine plugin: which offers it serves (https anywhere or a literal loopback server,
// reasoning off), how it counts (recounted only for a model whose public tokenizer is pinned), how it
// proves readiness (a local server warms up, a remote API is only described) and where its API key
// comes from. Settings refuse an offer whose key variable is unset. Offline, synthetic values.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import test from 'node:test';

import { OPENAI_THINKING_SWITCHES } from '@gyblos/engine-openai/constants';
import { NODE_ERROR_CODES } from '@gyblos/node/constants';
import {
  REMOTE_READINESS,
  type SellerEngineOffer,
} from '@gyblos/node/engine-factory';
import {
  createSellerEngine,
  engineOfferRefusal,
} from '@gyblos/node/engine-registry';
import { NodeError } from '@gyblos/node/errors';
import { parseNodeConfig } from '@gyblos/node/node-config';
import { sellerSettings } from '@gyblos/node/seller-settings';
import {
  CONTROL_METERING_MODES,
  ENGINE_KINDS,
  MODEL_CLASSIFICATIONS,
  REASONING_LEVELS,
} from '@gyblos/protocol/constants';

import { COMPLETE } from './support/fake-openai';
import {
  BASE,
  FAKE_SECRET,
  REPOSITORY_ROOT,
} from './support/node-config-fixtures';

const REMOTE: SellerEngineOffer = {
  index: 0,
  model: { kind: MODEL_CLASSIFICATIONS.CUSTOM, id: 'acme/chat-small' },
  engine: {
    kind: ENGINE_KINDS.OPENAI,
    url: 'https://api.example.com/v1',
    apiKeyEnv: 'UPSTREAM_API_KEY',
    upstreamModel: 'acme-chat-small-2026',
    contextTokens: 131_072,
  },
  reasoning: [REASONING_LEVELS.OFF],
};
const LOCAL: SellerEngineOffer = {
  ...REMOTE,
  model: {
    kind: MODEL_CLASSIFICATIONS.CATALOG,
    id: 'qwen3-0.6b',
    requested: 'qwen3:0.6b',
  },
  engine: {
    kind: ENGINE_KINDS.OPENAI,
    url: 'http://127.0.0.1:1234/v1',
    contextTokens: 32_768,
  },
};

void test('openai serves https anywhere or a literal loopback server, with reasoning off', () => {
  assert.equal(engineOfferRefusal(REMOTE), undefined);
  assert.equal(engineOfferRefusal(LOCAL), undefined);
  assert.equal(
    engineOfferRefusal({
      ...LOCAL,
      engine: { ...LOCAL.engine, url: 'http://[::1]:1234/v1' },
    }),
    undefined,
  );
  // Names wait for gyblos init (PR 8), as for Ollama.
  for (const url of [
    'http://localhost:1234/v1',
    'http://host.docker.internal:1234/v1',
  ])
    assert.equal(
      engineOfferRefusal({ ...LOCAL, engine: { ...LOCAL.engine, url } }),
      NODE_ERROR_CODES.SELLER_OFFER_ENGINE_UNSUPPORTED,
      url,
    );
  const { contextTokens: _omitted, ...withoutContext } = REMOTE.engine;
  assert.equal(
    engineOfferRefusal({ ...REMOTE, engine: withoutContext }),
    NODE_ERROR_CODES.SELLER_OFFER_ENGINE_UNSUPPORTED,
  );
  for (const reasoning of [
    [REASONING_LEVELS.LOW],
    [REASONING_LEVELS.OFF, REASONING_LEVELS.HIGH],
    [],
  ])
    assert.equal(
      engineOfferRefusal({ ...REMOTE, reasoning }),
      NODE_ERROR_CODES.SELLER_OFFER_REASONING_UNSUPPORTED,
    );
});

void test('a remote openai engine is declared, described for readiness and carries its key only to its URL', async () => {
  const requests: { url: string; authorization: string | null }[] = [];
  const prepared = createSellerEngine(REMOTE, {
    fetch: async (input, init) => {
      requests.push({
        url: String(input),
        authorization: new Headers(init?.headers).get('authorization'),
      });
      return new Response(
        JSON.stringify({ data: [{ id: 'acme-chat-small-2026' }] }),
      );
    },
    environment: { UPSTREAM_API_KEY: FAKE_SECRET },
  });
  assert.equal(requests.length, 0);
  assert.deepEqual(prepared.selection, {
    modelId: 'acme/chat-small',
    variant: null,
    quantization: null,
  });
  assert.equal(prepared.metering.mode, CONTROL_METERING_MODES.DECLARED);
  assert.deepEqual(prepared.readiness, REMOTE_READINESS);
  assert.equal(prepared.engine.capabilities().recountable, false);
  assert.deepEqual(await prepared.engine.describe(), {
    name: 'acme-chat-small-2026',
    contextTokens: 131_072,
  });
  assert.deepEqual(requests, [
    {
      url: 'https://api.example.com/v1/models',
      authorization: `Bearer ${FAKE_SECRET}`,
    },
  ]);
});

void test('any Qwen3 model behind an openai server is recounted with the shared pinned tokenizer', () => {
  const prepared = createSellerEngine(
    {
      ...LOCAL,
      model: {
        kind: MODEL_CLASSIFICATIONS.CATALOG,
        id: 'qwen3-4b',
        requested: 'qwen3-4b',
      },
    },
    { fetch: globalThis.fetch, environment: {} },
  );
  assert.equal(prepared.metering.mode, CONTROL_METERING_MODES.RECOUNTED);
});

void test('a loopback openai server serving a pinned-tokenizer model is recounted and warmed locally', () => {
  const prepared = createSellerEngine(LOCAL, {
    fetch: globalThis.fetch,
    environment: {},
  });
  assert.equal(prepared.metering.mode, CONTROL_METERING_MODES.RECOUNTED);
  assert.equal(prepared.engine.capabilities().recountable, true);
  assert.equal(prepared.readiness.localResources, true);
  assert.ok(prepared.readiness.warmup);
});

const remoteToml = (env = 'UPSTREAM_API_KEY') =>
  BASE +
  [
    '[[offers]]',
    'model = "acme/chat-small"',
    'custom = true',
    'reasoning = ["off"]',
    `engine = { kind = "openai", url = "https://api.example.com/v1", api_key_env = "${env}", context_tokens = 131072 }`,
    'free = { daily_token_cap = 20000, per_buyer_cap = 2000 }',
    '',
  ].join('\n');

void test('settings refuse an offer whose API key variable is unset or empty, naming the offer', () => {
  const parsed = parseNodeConfig(remoteToml());
  assert.ok(parsed.ok, JSON.stringify(parsed));
  for (const environment of [{}, { UPSTREAM_API_KEY: '' }])
    assert.throws(
      () => sellerSettings(parsed.config, environment),
      (error: unknown) =>
        error instanceof NodeError &&
        error.code === NODE_ERROR_CODES.SELLER_OFFER_API_KEY_MISSING &&
        error.offer === 0 &&
        !error.message.includes('UPSTREAM_API_KEY'),
    );
  const settings = sellerSettings(parsed.config, {
    UPSTREAM_API_KEY: FAKE_SECRET,
  });
  assert.equal(settings.offers[0]!.engine.engine.kind, ENGINE_KINDS.OPENAI);
  assert.ok(!JSON.stringify(settings).includes(FAKE_SECRET));
});

void test('examples/openai-free.toml is a file the seller daemon serves as written', () => {
  const parsed = parseNodeConfig(
    readFileSync(join(REPOSITORY_ROOT, 'examples/openai-free.toml'), 'utf8'),
  );
  assert.ok(parsed.ok, JSON.stringify(parsed));
  const [offer] = sellerSettings(parsed.config, {
    UPSTREAM_API_KEY: FAKE_SECRET,
  }).offers;
  assert.equal(offer!.engine.engine.kind, ENGINE_KINDS.OPENAI);
  assert.equal(
    createSellerEngine(offer!.engine, {
      fetch: globalThis.fetch,
      environment: { UPSTREAM_API_KEY: FAKE_SECRET },
    }).metering.mode,
    CONTROL_METERING_MODES.DECLARED,
  );
});

void test('openai refuses a base URL with a query or fragment, which would drop its version path', () => {
  for (const url of [
    'https://api.example.com/v1?',
    'https://api.example.com/v1#',
  ])
    assert.equal(
      engineOfferRefusal({ ...REMOTE, engine: { ...REMOTE.engine, url } }),
      NODE_ERROR_CODES.SELLER_OFFER_ENGINE_UNSUPPORTED,
      url,
    );
});

void test('settings refuse an API key read from a Gyblos or relay token variable', () => {
  for (const [env, relay] of [
    ['GYBLOS_RELAY_TOKEN', ''],
    ['GYBLOS_ANYTHING', ''],
    ['MY_RELAY_TOKEN', '[relays]\nrelay_token_env = "MY_RELAY_TOKEN"\n'],
  ] as const) {
    const parsed = parseNodeConfig(remoteToml(env).replace(BASE, BASE + relay));
    assert.ok(parsed.ok, JSON.stringify(parsed));
    assert.throws(
      () => sellerSettings(parsed.config, { [env]: FAKE_SECRET }),
      (error: unknown) =>
        error instanceof NodeError &&
        error.code === NODE_ERROR_CODES.SELLER_OFFER_API_KEY_UNSAFE &&
        error.offer === 0,
      env,
    );
  }
});

void test('only a local Qwen3 server is asked to keep thinking off; a hosted one never gets the field', async () => {
  const bodies: Record<string, unknown>[] = [];
  const fetch = (async (_input: unknown, init?: RequestInit) => {
    bodies.push(JSON.parse(String(init?.body)) as Record<string, unknown>);
    return new Response(COMPLETE, {
      status: 200,
      headers: { 'content-type': 'text/event-stream' },
    });
  }) as typeof globalThis.fetch;
  const qwen = {
    kind: MODEL_CLASSIFICATIONS.CATALOG,
    id: 'qwen3-4b',
    requested: 'qwen3-4b',
  } as const;
  for (const offer of [
    { ...LOCAL, model: qwen },
    { ...REMOTE, model: qwen },
  ])
    await createSellerEngine(offer, {
      fetch,
      environment: { UPSTREAM_API_KEY: 'synthetic' },
    }).engine.generate({ prompt: 'synthetic', maxTokens: 8 });
  assert.deepEqual(bodies[0]!.chat_template_kwargs, { enable_thinking: false });
  assert.equal('chat_template_kwargs' in bodies[1]!, false);
});

void test('a hosted offer gets the thinking switch only when its engine names one', async () => {
  const bodies: Record<string, unknown>[] = [];
  const fetch = (async (_input: unknown, init?: RequestInit) => {
    bodies.push(JSON.parse(String(init?.body)) as Record<string, unknown>);
    return new Response(COMPLETE, {
      status: 200,
      headers: { 'content-type': 'text/event-stream' },
    });
  }) as typeof globalThis.fetch;
  for (const offer of [
    {
      ...REMOTE,
      engine: {
        ...REMOTE.engine,
        thinking: OPENAI_THINKING_SWITCHES.ENABLE_THINKING,
      },
    },
    REMOTE,
  ])
    await createSellerEngine(offer, {
      fetch,
      environment: { UPSTREAM_API_KEY: 'synthetic' },
    }).engine.generate({ prompt: 'synthetic', maxTokens: 8 });
  assert.equal(bodies[0]!.enable_thinking, false);
  assert.equal('chat_template_kwargs' in bodies[0]!, false);
  assert.equal('enable_thinking' in bodies[1]!, false);
});

void test('a non-off level needs a thinking switch on a declared openai model; recounted models stay off', () => {
  const switched: SellerEngineOffer = {
    ...REMOTE,
    engine: {
      ...REMOTE.engine,
      thinking: OPENAI_THINKING_SWITCHES.ENABLE_THINKING,
    },
    reasoning: [REASONING_LEVELS.OFF, REASONING_LEVELS.HIGH],
  };
  assert.equal(engineOfferRefusal(switched), undefined);
  assert.equal(
    engineOfferRefusal({ ...switched, engine: REMOTE.engine }),
    NODE_ERROR_CODES.SELLER_OFFER_REASONING_UNSUPPORTED,
  );
  assert.equal(
    engineOfferRefusal({
      ...LOCAL,
      engine: {
        ...LOCAL.engine,
        thinking: OPENAI_THINKING_SWITCHES.CHAT_TEMPLATE,
      },
      reasoning: [REASONING_LEVELS.OFF, REASONING_LEVELS.LOW],
    }),
    NODE_ERROR_CODES.SELLER_OFFER_REASONING_UNSUPPORTED,
  );
});

void test('a non-off level reaches the server as the offer thinking switch, with its budget', async () => {
  const bodies: Record<string, unknown>[] = [];
  const fetch = (async (_input: unknown, init?: RequestInit) => {
    bodies.push(JSON.parse(String(init?.body)) as Record<string, unknown>);
    return new Response(COMPLETE, {
      status: 200,
      headers: { 'content-type': 'text/event-stream' },
    });
  }) as typeof globalThis.fetch;
  await createSellerEngine(
    {
      ...REMOTE,
      engine: {
        ...REMOTE.engine,
        thinking: OPENAI_THINKING_SWITCHES.ENABLE_THINKING,
      },
      reasoning: [REASONING_LEVELS.OFF, REASONING_LEVELS.HIGH],
    },
    { fetch, environment: { UPSTREAM_API_KEY: 'synthetic' } },
  ).engine.generate({
    prompt: 'synthetic',
    maxTokens: 8,
    reasoning: REASONING_LEVELS.HIGH,
  });
  assert.equal(bodies[0]!.enable_thinking, true);
  assert.equal(bodies[0]!.thinking_budget, 3072);
});
