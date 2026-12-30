import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import http2 from 'node:http2';
import { syncBuiltinESMExports } from 'node:module';
import { test, type TestContext } from 'node:test';

import { MAINNET, MAINNET_USDC, ROLE_FILES, rolePathIn } from '@gyblos/config';
import { fetchSellers } from '@gyblos/discovery-http';
import {
  FREE_CHAT_ROLES,
  P2P_ROLES,
  REASONING_LEVELS,
} from '@gyblos/protocol/constants';
import { buildFreeExecutionRequest } from '@gyblos/protocol/free-execution';
import { readDiagnostics } from '@gyblos/runtime/diagnostics';
import { createFreeExecutionClient } from '@gyblos/transport-iroh/free-client';

import { sellerTransport } from './support/gateway-seller-transport';
import { HTTPS_TEST_ORIGIN } from './support/https-peer';
import { NATIVE_TEST_OPTIONS } from './support/native-runtime';
import { connectFreeBuyer } from './support/seller-engine-buyer';

async function askRemaining(
  t: TestContext,
  host: Awaited<ReturnType<typeof sellerTransport>>,
  route: 'iroh' | 'https',
) {
  const { target, model } = host;
  const seller = {
    ...target,
    irohAvailable: false,
    directAddresses: route === 'https' ? [] : target.directAddresses,
    httpsOrigin: route === 'https' ? HTTPS_TEST_ORIGIN : undefined,
  };
  const { control, endpoint, remote, address, verifyRoute } =
    await connectFreeBuyer(t, seller, (origin, options) =>
      http2.connect(origin, options),
    );
  await control.getCatalog();
  const quote = await control.requestOffer({
    buyer: address,
    selection: {
      modelId: model.modelId,
      quantization: model.quantization,
      variant: null,
    },
    reasoning: REASONING_LEVELS.OFF,
    maxTokens: 16,
    maxAtomic: '0',
    priceCeilings: { inputAtomicPerMtok: '0', outputAtomicPerMtok: '0' },
    network: MAINNET,
    asset: MAINNET_USDC,
  });
  if (route === 'https')
    assert.deepEqual(quote.offer.endpoint, {
      relayUrl: null,
      directAddresses: [],
    });
  const client = createFreeExecutionClient(endpoint, remote, seller);
  const request = buildFreeExecutionRequest(quote, {
    messages: [{ role: FREE_CHAT_ROLES.USER, content: 'availability check' }],
    maxTokens: 16,
  });
  const answer = await client.execute(request);
  await client.settled();
  assert.equal(answer.text, model.answer);
  assert.equal(host.generationCount(), 1);
  verifyRoute();
}

async function status(): Promise<unknown> {
  const path = rolePathIn(process.env, P2P_ROLES.SELLER, ROLE_FILES.status);
  return JSON.parse(await readFile(path, 'utf8'));
}

const offline = {
  https: 'SELLER_HTTPS_OFFLINE',
  iroh: 'SELLER_RELAY_OFFLINE',
} as const;

async function verifyListenerLogs(
  first: 'iroh' | 'https',
  remaining: 'iroh' | 'https',
) {
  const directory = rolePathIn(
    process.env,
    P2P_ROLES.SELLER,
    ROLE_FILES.diagnostics,
  );
  const events = await readDiagnostics(directory, {
    component: 'seller-transport',
  });
  assert.deepEqual(
    events.map((event) => event.code).sort(),
    [offline[first], offline[remaining]].sort(),
  );
  assert.ok(
    events.every(
      (event) => event.phase === 'runtime' && event.operation === 'listen',
    ),
  );
  const encoded = JSON.stringify(events);
  for (const privateValue of [
    'synthetic listener failure',
    HTTPS_TEST_ORIGIN,
    '127.0.0.1',
    'availability check',
  ])
    assert.ok(!encoded.includes(privateValue));
}

for (const first of ['iroh', 'https'] as const) {
  void test(
    'dual seller updates both discovery views and status when ' +
      first +
      ' ends first',
    NATIVE_TEST_OPTIONS,
    async (t) => {
      const listen = t.mock.method(http2, 'createSecureServer');
      syncBuiltinESMExports();
      const host = await sellerTransport(t, 'both', 'openai', 'free');
      const { closeIroh, model, target } = host;
      const server = listen.mock.calls[0]?.result;
      assert.ok(closeIroh && server);
      const listing = async (auto: boolean) => {
        const page = await fetchSellers({
          baseUrl: 'http://127.0.0.1:9/v1',
          model: model.modelId,
          now: Date.now,
          fetch: globalThis.fetch,
          auto,
        });
        assert.equal(page.dropped, 0);
        return page.sellers;
      };
      const before = await listing(true);
      assert.equal(before.length, 1);
      assert.equal(before[0]?.irohAvailable, true);
      assert.equal(before[0]?.httpsOrigin, HTTPS_TEST_ORIGIN);
      assert.equal((await listing(false)).length, 1);
      const disconnect = async (route: 'iroh' | 'https') => {
        if (route === 'iroh') return closeIroh();
        server.emit('error', new Error('synthetic listener failure'));
      };
      await disconnect(first);
      const remaining = first === 'iroh' ? 'https' : 'iroh';
      await t.waitFor(
        async () => {
          assert.partialDeepStrictEqual(await status(), {
            status: 'ready',
            transportMode: remaining,
            configuredTransportMode: 'both',
          });
          const rows = await listing(true);
          assert.equal(rows.length, 1);
          assert.equal(rows[0]?.presence.nodeId, target.nodeId);
          assert.ok(rows[0]!.presence.sequence > before[0]!.presence.sequence);
          assert.equal(Boolean(rows[0]?.irohAvailable), false);
          assert.equal(
            rows[0]?.httpsOrigin,
            remaining === 'https' ? HTTPS_TEST_ORIGIN : undefined,
          );
          assert.equal(
            (await listing(false)).length,
            remaining === 'iroh' ? 1 : 0,
          );
        },
        { timeout: 3000 },
      );
      await askRemaining(t, host, remaining);
      await disconnect(remaining);
      await t.waitFor(() => verifyListenerLogs(first, remaining));
      await t.waitFor(
        async () => {
          assert.partialDeepStrictEqual(await status(), {
            status: 'failed',
            phase: 'runtime',
            code: offline[remaining],
          });
          assert.equal((await listing(true)).length, 0);
          assert.equal((await listing(false)).length, 0);
        },
        { timeout: 3000 },
      );
    },
  );
}
