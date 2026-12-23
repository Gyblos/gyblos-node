import assert from 'node:assert/strict';
import test from 'node:test';

import {
  BUYER_SELECTION,
  ERROR_DIAGNOSTICS,
  SELLER_FAILURE_PHASES,
} from '@gyblos/buyer/constants';
import { connectFreeControl } from '@gyblos/buyer/control';
import { discoverBuyerSellers } from '@gyblos/buyer/discovery';
import { withKnownRoutes } from '@gyblos/buyer/known-routes';
import {
  answeredSellers,
  askWithin,
  type KnownAnswer,
} from '@gyblos/buyer/known-sellers';
import type { ModelRoute } from '@gyblos/buyer/model-routes';
import { selectVerifiedBuyerQuote } from '@gyblos/buyer/selection';
import type { LocalSellerStats } from '@gyblos/buyer/selection-stats';
import type { SellerFailure } from '@gyblos/buyer/seller-failures';
import {
  CONTROL_CODES,
  PUBLIC_RECORD_LIMITS,
} from '@gyblos/protocol/constants';

import { memoryEndpoint } from './support/memory-endpoint';
import { empty, listing, renewalRig, type Config } from './support/renewal-rig';

const LIFE_MS = PUBLIC_RECORD_LIMITS.presenceLifetimeMs;
const MINUTE_MS = 60_000;
const RELAY = 'https://relay.test';
const SELECTION = {
  modelId: 'example/model',
  variant: null,
  quantization: 'q4',
};
const offer = { owner: 'owner', nodeId: 'seller', selection: SELECTION };

function remembering() {
  let at = 1000;
  let usable: string[] = [offer.nodeId];
  const answers = answeredSellers(
    async () => usable,
    () => at,
  );
  const manager = answers.recording({
    execute: async (_quote: { offer: typeof offer }, fails?: boolean) => {
      if (fails) throw new Error('no answer');
      return 'answer';
    },
  });
  return {
    answers,
    answer: () => manager.execute({ offer }),
    fail: () => manager.execute({ offer }, true),
    after: (ms: number) => (at += ms),
    channels: (nodeIds: string[]) => (usable = nodeIds),
    list: (...nodeIds: string[]) => answers.known(new Set(nodeIds)),
    nodeIds: async () => (await answers.known()).map(({ nodeId }) => nodeId),
  };
}

void test('a seller is known for 90 s after its answer, and only with a usable channel', async () => {
  const run = remembering();
  await run.list(offer.nodeId);
  assert.deepEqual(await run.nodeIds(), []);
  await assert.rejects(run.fail());
  assert.deepEqual(await run.nodeIds(), []);
  assert.equal(await run.answer(), 'answer');
  run.after(LIFE_MS - 1);
  assert.deepEqual(await run.nodeIds(), [offer.nodeId]);
  run.channels([]);
  assert.deepEqual(await run.nodeIds(), []);
  run.channels([offer.nodeId]);
  run.after(1);
  assert.deepEqual(await run.nodeIds(), []);
  await run.answer();
  run.after(-1);
  assert.deepEqual(await run.nodeIds(), []);
});

void test('a seller the public list stopped showing is known for ten minutes at most, however many answers it gives', async () => {
  const run = remembering();
  const talk = async (ms: number) => {
    for (let spent = 0; spent < ms; spent += MINUTE_MS) {
      run.after(MINUTE_MS);
      await run.answer();
    }
  };
  await run.answer();
  assert.deepEqual(await run.nodeIds(), []);
  await run.list(offer.nodeId);
  await run.answer();
  await talk(9 * MINUTE_MS);
  await run.list('another');
  assert.deepEqual(await run.nodeIds(), [offer.nodeId]);
  await talk(MINUTE_MS);
  assert.deepEqual(await run.nodeIds(), []);
  await run.list(offer.nodeId);
  await run.answer();
  assert.deepEqual(await run.nodeIds(), [offer.nodeId]);
});

void test('the buyer remembers a bounded number of listed sellers, the last ones it saw', async () => {
  const run = remembering();
  await run.list(offer.nodeId);
  await run.answer();
  const others = Array.from({ length: 4095 }, (_, index) => `other-${index}`);
  await run.list(...others);
  assert.deepEqual(await run.nodeIds(), [offer.nodeId]);
  await run.list(offer.nodeId);
  await run.list(...others);
  assert.deepEqual(await run.nodeIds(), [offer.nodeId]);
  await run.list('one more');
  assert.deepEqual(await run.nodeIds(), []);
});

void test('a seller that cannot be reached is forgotten, one that refuses is not', async () => {
  const run = remembering();
  const reported: string[] = [];
  const failed = (code: SellerFailure['code'], nodeId = offer.nodeId) =>
    run.answers
      .watching({
        onSellerFailure: (failure: SellerFailure) =>
          reported.push(failure.code),
      })
      .onSellerFailure({
        nodeId,
        phase: SELLER_FAILURE_PHASES.CONNECT,
        code,
      });
  await run.list(offer.nodeId);
  await run.answer();
  failed(CONTROL_CODES.BUSY);
  failed(ERROR_DIAGNOSTICS.TIMEOUT, 'another');
  assert.deepEqual(await run.nodeIds(), [offer.nodeId]);
  failed(ERROR_DIAGNOSTICS.TIMEOUT);
  assert.deepEqual(await run.nodeIds(), []);
  assert.deepEqual(reported, [
    CONTROL_CODES.BUSY,
    ERROR_DIAGNOSTICS.TIMEOUT,
    ERROR_DIAGNOSTICS.TIMEOUT,
  ]);
});

void test('an unlisted known seller stays a candidate only for its own model, a paid request, its registered owner and this route', async (t) => {
  const host = await renewalRig(t, () => [empty]);
  const { owner, nodeId } = host.run.catalog;
  const open: Config = {
    ...host.config,
    sellers: [],
    identity: { rpcUrl: 'https://rpc.test' },
    discovery: { ...host.config.discovery, open: true },
  };
  const known = [
    { owner, nodeId, selection: open.request.selection, answeredAt: 0 },
  ];
  const checked: string[] = [];
  const candidates = async (
    config: Config = open,
    options: Partial<Parameters<typeof discoverBuyerSellers>[2]> = {},
    answers: readonly KnownAnswer[] = known,
  ) => {
    const found = await discoverBuyerSellers(config, host.home.state, {
      fetch: async () => empty(),
      now: host.run.context.now,
      openRelay: RELAY,
      verifyIdentity: async (seller) => checked.push(seller.owner) > 0,
      known: async () => answers,
      ...options,
    });
    assert.deepEqual(
      [...(found.unlisted ?? [])],
      found.sellers.map((seller) => seller.nodeId),
    );
    return found.sellers;
  };
  const kept = [
    { owner, nodeId, relayUrl: RELAY, directAddresses: [], unlisted: true },
  ];
  assert.deepEqual(await candidates(), kept);
  assert.deepEqual(checked, [owner]);
  assert.deepEqual(await candidates({ ...open, pinnedNodeId: nodeId }), kept);
  const free = { ...open.request, maxAtomic: '0' };
  const other = { ...SELECTION, modelId: 'another/model' };
  for (const refused of [
    candidates(open, {}, []),
    candidates(open, { verifyIdentity: async () => false }),
    candidates(open, { excluded: new Set([nodeId]) }),
    candidates(open, { openRelay: undefined }),
    candidates({ ...open, pinnedNodeId: '0'.repeat(nodeId.length) }),
    candidates({ ...open, request: free }),
    candidates({ ...open, request: { ...open.request, selection: other } }),
    candidates({ ...open, discovery: host.config.discovery }),
  ])
    assert.deepEqual(await refused, []);
  const [configured] = host.config.sellers;
  assert.deepEqual(await candidates(host.config, { openRelay: undefined }), [
    configured,
  ]);
  assert.deepEqual(
    await candidates(
      host.config,
      {},
      known.map((answer) => ({ ...answer, owner: 'another owner' })),
    ),
    [],
  );
});

void test('a known seller the public list shows is used as listed', async (t) => {
  const host = await renewalRig(t, (run) => [listing(run)]);
  const { owner, nodeId } = host.run.catalog;
  const shown: string[] = [];
  const found = await discoverBuyerSellers(host.config, host.home.state, {
    fetch: async () => listing(host.run)(),
    now: host.run.context.now,
    known: async (listed = new Set()) => {
      shown.push(...listed);
      return [
        {
          owner,
          nodeId,
          selection: host.config.request.selection,
          answeredAt: 0,
        },
      ];
    },
  });
  assert.deepEqual(
    found.sellers.map((seller) => seller.nodeId),
    [nodeId],
  );
  assert.equal(found.unlisted, undefined);
  assert.deepEqual(shown, [nodeId]);
});

void test('only an unlisted seller is asked again for its records, within the quote window', async () => {
  const dropped: string[] = [];
  const snapshots = { drop: (nodeId: string) => void dropped.push(nodeId) };
  const { signal } = new AbortController();
  const config = { unlisted: new Set(['hidden']) };
  const within = (nodeId: string) =>
    askWithin(config, { snapshots }, { nodeId }, signal);
  assert.equal(within('listed'), signal);
  assert.deepEqual(dropped, []);
  const short = askWithin(
    config,
    { snapshots, windowMs: 1 },
    { nodeId: 'hidden' },
    signal,
  );
  assert.deepEqual(dropped, ['hidden']);
  await new Promise((resolve) => {
    short.addEventListener('abort', resolve, { once: true });
  });
  assert.ok(BUYER_SELECTION.windowMs < BUYER_SELECTION.snapshotMs);
});

void test('the model of a known seller stays in the model list, without taking a listed name', async () => {
  const route = (id: string, extra: Partial<ModelRoute> = {}): ModelRoute => ({
    id,
    aliases: [],
    selection: { ...SELECTION, modelId: id, quantization: null },
    maxTokens: 64,
    offers: { free: true, paid: false },
    ...extra,
  });
  const routes = (listed: readonly ModelRoute[], known = [offer]) =>
    withKnownRoutes(
      { routes: async () => listed },
      async () => known.map((answer) => ({ ...answer, answeredAt: 0 })),
      32,
    ).routes();
  const kept = {
    id: 'example/model@q4',
    aliases: ['example/model'],
    selection: SELECTION,
    maxTokens: 32,
    offers: { free: false, paid: true },
  };
  const other = route('another/model');
  assert.deepEqual(await routes([other]), [other, kept]);
  assert.deepEqual(await routes([other], []), [other]);
  const same = route('example/model@q4', { selection: SELECTION });
  assert.deepEqual(await routes([same]), [same]);
  const sibling = route('example/model@q8', {
    aliases: ['example/model'],
    selection: { ...SELECTION, quantization: 'q8' },
  });
  assert.deepEqual(await routes([sibling]), [
    sibling,
    { ...kept, aliases: [] },
  ]);
});

void test('the bare name of a hidden model stays when the buyer has its own name for it', async () => {
  const own: ModelRoute = {
    id: 'my-model',
    aliases: [],
    selection: SELECTION,
    maxTokens: 64,
  };
  const names = await withKnownRoutes(
    { routes: async () => [own] },
    async () => [{ ...offer, answeredAt: 0 }],
    32,
  ).routes();
  assert.deepEqual(
    names.map(({ id, aliases }) => [id, aliases]),
    [
      ['my-model', []],
      ['example/model@q4', ['example/model']],
    ],
  );
});

void test('a configured seller whose remembered records are current is used as before while the public list does not show it', async (t) => {
  const host = await renewalRig(t, () => []);
  const { owner, nodeId } = host.run.catalog;
  const find = (page: typeof empty) =>
    discoverBuyerSellers(host.config, host.home.state, {
      fetch: async () => page(),
      now: host.run.context.now,
      known: async () => [
        {
          owner,
          nodeId,
          selection: host.config.request.selection,
          answeredAt: 0,
        },
      ],
    });
  await find(listing(host.run));
  const found = await find(empty);
  assert.deepEqual(
    found.sellers.map((seller) => seller.nodeId),
    [nodeId],
  );
  assert.equal(found.unlisted, undefined);
});

void test('an unlisted seller that cannot be reached is not set aside for when it is listed again', async (t) => {
  const host = await renewalRig(t, () => []);
  const { nodeId } = host.run.catalog;
  const { buyer } = host.run.request.params;
  const endpoint = memoryEndpoint(host.run);
  const stats = new Map<string, LocalSellerStats>();
  const ask = (unlisted: boolean, reachable: boolean) =>
    selectVerifiedBuyerQuote(
      { ...host.config, ...(unlisted && { unlisted: new Set([nodeId]) }) },
      {
        buyer,
        stats,
        now: host.run.context.now,
        connect: async (seller) => {
          if (!reachable) throw new Error('Synthetic unreachable seller');
          return connectFreeControl(
            seller,
            { endpoint, relayOnly: false, buyer },
            host.run.context.now,
          );
        },
      },
    );
  assert.equal((await ask(true, false)).ok, false);
  assert.equal(stats.get(nodeId)?.cooldownUntil ?? null, null);
  assert.equal((await ask(false, true)).ok, true);
  assert.equal((await ask(false, false)).ok, false);
  assert.ok(stats.get(nodeId)?.cooldownUntil);
});
