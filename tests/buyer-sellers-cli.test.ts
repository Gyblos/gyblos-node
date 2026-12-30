import assert from 'node:assert/strict';
import { join } from 'node:path';
import { Readable, Writable } from 'node:stream';
import test from 'node:test';

import { buyerSelection } from '@gyblos/buyer/free-startup';
import { homeLayout } from '@gyblos/config/home';
import { main as chatMain } from '@gyblos/node-app/buyer-chat-cli';
import { main as sellersMain } from '@gyblos/node-app/buyer-sellers-cli';
import { EXECUTION_PROFILES } from '@gyblos/protocol/constants';
import { signPublicV2 } from '@gyblos/protocol/public-v2';

import { writeBuyerConfig } from './support/buyer-config';
import { discoveryHome, discoveryRun } from './support/buyer-discovery';
import {
  DISCOVERY_NOW,
  discoverySeller,
  fakeFetch,
  jsonResponse,
  sellersBody,
} from './support/discovery-fixture';

async function sellersHome() {
  const home = await discoveryHome();
  const run = await discoveryRun();
  await writeBuyerConfig(
    join(homeLayout(home.environment).roles.buyer, 'config.toml'),
    run.config,
  );
  return { home, run };
}

void test('gyblos buyer sellers lists index sellers with model, price, free/paid and status', async (t) => {
  const { home, run } = await sellersHome();
  t.after(async () => {
    await run.wire.close();
    await home.close();
  });
  const { fetch: fake, calls } = fakeFetch(
    () =>
      new Response(
        JSON.stringify({ sellers: [run.entry], next: null, generatedAt: 0 }),
        { status: 200 },
      ),
  );
  const out: string[] = [];
  const err: string[] = [];
  const code = await sellersMain([], {
    environment: home.environment,
    fetchImpl: fake,
    now: run.context.now,
    out: (text) => out.push(text),
    err: (text) => err.push(text),
  });
  assert.deepEqual(err, []);
  assert.equal(code, undefined);
  assert.equal(calls.length, 2);
  assert.match(calls[0]!.url, /\/sellers\?/);
  assert.match(calls[0]!.url, /model=/);
  assert.deepEqual(
    calls.map(({ url }) => new URL(url).searchParams.get('transport')),
    ['auto', 'auto'],
  );
  assert.match(new URL(calls[1]!.url).pathname, /\/models$/);
  const text = out.join('');
  assert.match(text, new RegExp(run.known.catalog.nodeId.slice(0, 8)));
  assert.match(text, /alive/);
  assert.match(text, new RegExp(run.config.request.selection.modelId));
  assert.match(text, /paid/);
});

void test('gyblos buyer sellers --json prints the structured listing and --model filters', async (t) => {
  const { home, run } = await sellersHome();
  t.after(async () => {
    await run.wire.close();
    await home.close();
  });
  const { fetch: fake } = fakeFetch(
    () =>
      new Response(
        JSON.stringify({ sellers: [run.entry], next: null, generatedAt: 0 }),
        { status: 200 },
      ),
  );
  const out: string[] = [];
  await sellersMain(
    ['--json', '--model', run.config.request.selection.modelId],
    {
      environment: home.environment,
      fetchImpl: fake,
      now: run.context.now,
      out: (text) => out.push(text),
    },
  );
  const document = JSON.parse(out.join('')) as {
    ok: boolean;
    version: number;
    data: {
      sellers: {
        nodeId: string;
        state: string;
        source: string;
        models: { modelId: string; free: boolean }[];
      }[];
    };
  };
  assert.equal(document.ok, true);
  assert.equal(document.version, 1);
  const parsed = document.data;
  const row = parsed.sellers.find((seller) => seller.source === 'index');
  assert.ok(row);
  assert.equal(row.nodeId, run.known.catalog.nodeId);
  assert.equal(row.state, 'alive');
  assert.equal(row.models[0]!.modelId, run.config.request.selection.modelId);
  assert.equal(row.models[0]!.free, false);
});

void test('gyblos buyer sellers says how to see the served models when nobody serves the one asked for', async (t) => {
  const { home, run } = await sellersHome();
  t.after(async () => {
    await run.wire.close();
    await home.close();
  });
  const { sellers } = run.config;
  const model = run.config.request.selection.modelId;
  const list = async (
    models: () => Response,
    args = ['--model', 'nobody/serves-this'],
  ) => {
    const out: string[] = [];
    const code = await sellersMain(args, {
      environment: home.environment,
      fetchImpl: async (url) =>
        new URL(url).pathname.endsWith('/models')
          ? models()
          : new Response(
              JSON.stringify({ sellers: [], next: null, generatedAt: 0 }),
            ),
      now: run.context.now,
      out: (text) => out.push(text),
    });
    assert.equal(code, undefined);
    return out.join('').trimEnd().split('\n').at(-1);
  };
  const served = Array.from({ length: 22 }, (_unused, at) => `model-${at}`);
  assert.equal(
    await list(
      () =>
        new Response(
          JSON.stringify({
            transport: 'auto',
            models: served.map((id) => ({ id, sellers: 1 })),
            generatedAt: 0,
          }),
        ),
    ),
    `The discovery index lists no seller of nobody/serves-this right now. Models served now: ${served.slice(0, 20).join(', ')} and 2 more.`,
  );
  const unreadable = () => new Response(null, { status: 503 });
  assert.equal(sellers.length, 1);
  assert.equal(
    await list(unreadable),
    'The discovery index lists no seller of nobody/serves-this right now. The list of served models could not be read; try again later.',
  );
  await writeBuyerConfig(
    join(homeLayout(home.environment).roles.buyer, 'config.toml'),
    {
      ...run.config,
      sellers: [],
      identity: { rpcUrl: 'https://rpc.example.org/' },
      discovery: { ...run.config.discovery!, open: true },
    },
  );
  assert.equal(
    await list(unreadable),
    'No seller serves nobody/serves-this right now. The list of served models could not be read; try again later.',
  );
  assert.equal(
    await list(unreadable, []),
    `No seller serves ${model} right now. It is the model in your settings; to see another, run \`gyblos buyer sellers --model <id>\`. The list of served models could not be read; try again later.`,
  );
});

void test('an unknown --seller id is refused with BUYER_SELLER_UNKNOWN', async (t) => {
  const { home, run } = await sellersHome();
  t.after(async () => {
    await run.wire.close();
    await home.close();
  });
  const previous = process.env.GYBLOS_HOME;
  process.env.GYBLOS_HOME = home.environment.GYBLOS_HOME;
  t.after(() => {
    if (previous === undefined) delete process.env.GYBLOS_HOME;
    else process.env.GYBLOS_HOME = previous;
  });
  await assert.rejects(
    buyerSelection({ pinnedNodeId: 'ff'.repeat(32) }),
    (error: unknown) =>
      (error as { reason?: string }).reason === 'BUYER_SELLER_UNKNOWN',
  );
  const prepared = await buyerSelection({
    pinnedNodeId: run.known.catalog.nodeId,
    automaticChannels: false,
  });
  assert.equal(prepared.config.pinnedNodeId, run.known.catalog.nodeId);
  assert.equal(prepared.config.session?.automaticChannels, false);
});

void test('chat --seller and --no-auto-channel reach the buyer startup options', async (t) => {
  const nodeId = 'ab'.repeat(32);
  let captured: Record<string, unknown> | undefined;
  const input = Readable.from(['/exit\n']);
  const output: string[] = [];
  await chatMain(
    {
      start: async (options) => {
        captured = options as Record<string, unknown>;
        return {
          chat: {
            model: 'synthetic',
            maxTokens: 8,
            maxAtomic: '0',
            request: (async () => assert.fail('no request')) as typeof fetch,
          },
          close: async () => {},
        };
      },
      input,
      output: new Writable({
        write(chunk, _encoding, callback) {
          output.push(String(chunk));
          callback();
        },
      }),
    },
    ['--seller', nodeId, '--no-auto-channel', '--json'],
  );
  assert.equal(captured?.pinnedNodeId, nodeId);
  assert.equal(captured?.automaticChannels, false);
});

void test('gyblos buyer sellers without a buyer config prints the init hint and exits 1', async (t) => {
  const home = await discoveryHome();
  t.after(async () => {
    await home.close();
  });
  const err: string[] = [];
  const code = await sellersMain([], {
    environment: home.environment,
    err: (text) => err.push(text),
  });
  assert.equal(code, 1);
  assert.match(err.join(''), /gyblos buyer init/);
});

void test('gyblos buyer sellers rejects an unknown flag with usage and exit 1', async (t) => {
  const { home, run } = await sellersHome();
  t.after(async () => {
    await run.wire.close();
    await home.close();
  });
  const err: string[] = [];
  const code = await sellersMain(['--bogus'], {
    environment: home.environment,
    err: (text) => err.push(text),
  });
  assert.equal(code, 1);
  assert.match(err.join(''), /Usage: gyblos buyer sellers/);
});

void test('chat rejects an unknown flag with usage and exit code 1', async (t) => {
  const previousExit = process.exitCode;
  const errors: string[] = [];
  const originalError = console.error;
  console.error = (text: unknown) => errors.push(String(text));
  t.after(() => {
    console.error = originalError;
    process.exitCode = previousExit;
  });
  await chatMain({}, ['--bogus']);
  assert.equal(process.exitCode, 1);
  assert.match(errors.join(''), /Usage: gyblos buyer chat/);
});

async function mixedSeller(modelId: string, compatible: boolean) {
  const source = await discoverySeller({ modelId });
  const first = source.catalog.models[0]!;
  const catalog = {
    ...source.catalog,
    models: [
      {
        ...first,
        profiles: [compatible ? EXECUTION_PROFILES.BASE : 'other-v2'],
      },
      { ...first, modelId: 'unsupported-model', profiles: ['other-v2'] },
      { ...first, modelId: 'compatible-sibling' },
    ],
  };
  return {
    catalog: await signPublicV2(catalog, source.signer),
    presence: await source.presenceFor(catalog),
  };
}

void test('buyer sellers shows only compatible index models without dropping a mixed seller', async (t) => {
  const { home, run } = await sellersHome();
  t.after(async () => {
    await run.wire.close();
    await home.close();
  });
  const modelId = run.config.request.selection.modelId;
  const rows = [
    await mixedSeller(modelId, true),
    await mixedSeller(modelId, false),
  ];
  const listing = async (args: string[]) => {
    const out: string[] = [];
    await sellersMain(['--json', ...args], {
      environment: home.environment,
      now: () => DISCOVERY_NOW,
      fetchImpl: async () => jsonResponse(200, sellersBody(rows)),
      out: (text) => out.push(text),
    });
    const result = JSON.parse(out.join('')) as {
      data: { sellers: { source: string; models: { modelId: string }[] }[] };
    };
    return result.data.sellers
      .filter((row) => row.source === 'index')
      .map((row) => row.models.map((m) => m.modelId));
  };
  assert.deepEqual(await listing(['--model', modelId]), [[modelId]]);
  assert.deepEqual(await listing([]), [[modelId, 'compatible-sibling']]);
});

void test('buyer sellers distinguishes an incompatible model from one nobody serves', async (t) => {
  const { home, run } = await sellersHome();
  t.after(async () => {
    await run.wire.close();
    await home.close();
  });
  const modelId = run.config.request.selection.modelId;
  const seller = await mixedSeller(modelId, false);
  for (const args of [['--model', modelId], []]) {
    const out: string[] = [];
    await sellersMain(args, {
      environment: home.environment,
      now: () => DISCOVERY_NOW,
      fetchImpl: async (url) =>
        String(url).endsWith('/models')
          ? jsonResponse(200, {
              models: [{ id: modelId, sellers: 1 }],
              generatedAt: DISCOVERY_NOW,
            })
          : jsonResponse(200, sellersBody([seller])),
      out: (text) => out.push(text),
    });
    const text = out.join('');
    assert.ok(
      text.includes(
        `The buyer found no compatible seller of ${modelId} in the discovery index.`,
      ),
    );
    assert.doesNotMatch(text, /compatible-sibling/);
    assert.equal(
      text.includes('the model in your settings'),
      args.length === 0,
    );
  }
});
