import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';

import { BUYER_DISCOVERY } from '@gyblos/buyer/constants';
import { BUYER_AUTH_KEYS } from '@gyblos/config/buyer-auth';
import { solanaChain } from '@gyblos/config/chain';
import { MAINNET, MAINNET_USDC, SOLANA_NETWORKS } from '@gyblos/config/network';
import { buyer, buyerIdentity } from '@gyblos/gateway/host';
import { signInAcceptanceBuyer } from '@gyblos/lab-harness/acceptance/buyer-session';
import { PUBLIC_RECORD_KINDS } from '@gyblos/protocol/constants';
import { sellerHttpsProof } from '@gyblos/protocol/https-route';

import {
  indexNode,
  MODEL,
  type IndexNode,
} from './support/discovery-index-fixture';

async function environment(t: test.TestContext, transport?: string) {
  const root = await mkdtemp(join(tmpdir(), 'gateway-peer-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const home = join(root, 'user');
  t.mock.property(process, 'env', {
    GYBLOS_HOME: home,
    GYBLOS_LAB_HOME: join(root, 'lab'),
    GYBLOS_BUYER_TRANSPORT: transport,
  });
  return home;
}

async function advertised(seller: IndexNode, priced = false) {
  const issuedAt = Date.now();
  const { record } = seller.catalog(1, {
    issuedAt,
    network: MAINNET,
    asset: MAINNET_USDC,
  });
  assert.equal(record.kind, PUBLIC_RECORD_KINDS.CATALOG);
  if (!priced) record.models[0]!.pricing.outputAtomicPerMtok = '0';
  const catalog = seller.sign(record);
  const presence = await seller.presence(2, catalog, { issuedAt });
  const httpsProof = await sellerHttpsProof(
    presence,
    'https://seller.example.com',
    seller.signer,
  );
  return { catalog, presence, httpsProof };
}

async function session(t: test.TestContext) {
  const original = Object.getOwnPropertyDescriptor(BUYER_AUTH_KEYS, 0);
  assert.ok(original);
  t.after(() => {
    Object.defineProperty(BUYER_AUTH_KEYS, 0, original);
  });
  await buyerIdentity('42', SOLANA_NETWORKS.MAINNET);
  await signInAcceptanceBuyer();
}

for (const [transport, feed, relayOnly] of [
  [undefined, 'auto', false],
  ['auto', 'auto', false],
  ['https', 'https', false],
  ['iroh', null, false],
  ['auto', null, true],
] as const) {
  void test(
    'hosted buyer verifies only the selected discovery feed and eligible free sellers over ' +
      (relayOnly
        ? 'relay-only Iroh'
        : (transport ?? 'default automatic selection')),
    async (t) => {
      await environment(t, transport);
      if (relayOnly) process.env.GYBLOS_BUYER_RELAY_ONLY = '1';
      await session(t);
      const seller = indexNode();
      const target = {
        node: seller.nodeId,
        id: MODEL,
        quantization: 'Q4_K_M',
        variant: null,
      };
      const good = await advertised(seller);
      const other = await advertised(indexNode());
      const paid = await advertised(seller, true);
      const classic = { catalog: good.catalog, presence: good.presence };
      const dual = {
        ...classic,
        httpsProof: await sellerHttpsProof(
          good.presence,
          'https://seller.example.com',
          seller.signer,
          true,
        ),
      };
      const attempts: Request[] = [];
      let entries: unknown[] = [];
      t.mock.method(
        globalThis,
        'fetch',
        async (input: string | URL | Request, init?: RequestInit) => {
          attempts.push(new Request(input, init));
          return Response.json({
            sellers: entries,
            next: null,
            generatedAt: Date.now(),
          });
        },
      );
      async function models(page: unknown[], available: boolean) {
        entries = page;
        const service = await buyer('42', [target], false);
        try {
          const response = await service.run(
            'models',
            {},
            new AbortController().signal,
          );
          assert.equal(response.status, 200);
          assert.equal(attempts.length, 1);
          const request = attempts.pop()!;
          const url = new URL(request.url);
          assert.equal(
            url.origin,
            new URL(solanaChain(SOLANA_NETWORKS.MAINNET).discoveryUrl).origin,
          );
          assert.equal(url.searchParams.get('model'), MODEL);
          assert.equal(url.searchParams.get('transport'), feed);
          assert.deepEqual(
            [...request.headers],
            [['accept', 'application/json']],
          );
          assert.deepEqual(await response.json(), {
            models: available ? [{ id: MODEL, trial: false }] : [],
          });
        } finally {
          await service.close();
        }
      }
      await models([classic], feed !== 'https');
      await models([good], feed !== null);
      await models([dual], feed !== null);
      await models([{ ...good, httpsProof: other.httpsProof }], false);
      if (feed === 'auto') {
        await models([other, classic], true);
        await models([other, paid], false);
      }
      await models(
        [feed ? other : { catalog: other.catalog, presence: other.presence }],
        false,
      );
      await models(
        [feed ? paid : { catalog: paid.catalog, presence: paid.presence }],
        false,
      );
    },
  );
}

void test('hosted discovery follows signed seller pages to its pin and bounds a missing or cyclic lookup', async (t) => {
  await environment(t, 'https');
  await session(t);
  const seller = indexNode();
  const target = {
    node: seller.nodeId,
    id: MODEL,
    quantization: 'Q4_K_M',
    variant: null,
  };
  const good = await advertised(seller);
  const other = await advertised(indexNode());
  const cursors: (string | null)[] = [];
  let found = true;
  let repeat = false;
  t.mock.method(
    globalThis,
    'fetch',
    async (input: string | URL | Request, init?: RequestInit) => {
      const request = new Request(input, init);
      const query = new URL(request.url).searchParams;
      assert.equal(query.get('model'), MODEL);
      assert.equal(query.get('transport'), 'https');
      cursors.push(query.get('cursor'));
      return Response.json({
        sellers: [found && cursors.length === 2 ? good : other],
        next: repeat ? 'page-1' : 'page-' + cursors.length,
        generatedAt: Date.now(),
      });
    },
  );
  async function lookup() {
    cursors.length = 0;
    const service = await buyer('42', [target], false);
    try {
      const response = await service.run(
        'models',
        {},
        new AbortController().signal,
      );
      assert.equal(response.status, 200);
      assert.deepEqual(await response.json(), {
        models: found ? [{ id: MODEL, trial: false }] : [],
      });
    } finally {
      await service.close();
    }
  }
  await lookup();
  assert.deepEqual(cursors, [null, 'page-1']);
  found = false;
  repeat = true;
  await lookup();
  assert.deepEqual(cursors, [null, 'page-1']);
  repeat = false;
  await lookup();
  assert.equal(cursors.length, BUYER_DISCOVERY.maxPages);
});

void test('a hosted buyer without a session cannot query discovery, spend grants or send chat', async (t) => {
  await environment(t, 'auto');
  const attempts = t.mock.method(globalThis, 'fetch', async () =>
    assert.fail('No external request before sign-in'),
  );
  const service = await buyer('42', [], true);
  try {
    const signal = new AbortController().signal;
    for (const command of ['models', 'trial', 'claim', 'chat'] as const)
      assert.equal((await service.run(command, {}, signal)).status, 401);
    assert.equal(attempts.mock.callCount(), 0);
  } finally {
    await service.close();
  }
});

void test('a bad buyer transport or incompatible relay mode refuses startup before creating an identity', async (t) => {
  const home = await environment(t, 'unknown');
  await assert.rejects(buyer('42', [], false));
  process.env.GYBLOS_BUYER_TRANSPORT = 'https';
  process.env.GYBLOS_BUYER_RELAY_ONLY = '1';
  await assert.rejects(buyer('42', [], false));
  assert.equal(existsSync(home), false);
});
