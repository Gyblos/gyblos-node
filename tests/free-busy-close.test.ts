import assert from 'node:assert/strict';
import { test, type TestContext } from 'node:test';

import type { Endpoint } from '@number0/iroh';

import { TRANSPORT_LIMITS, type TransportLimits } from '@gyblos/config';
import { createControlQuote } from '@gyblos/core/control-quotes';
import {
  FREE_CHAT_ROLES,
  FREE_EXECUTION_CODES,
  FREE_STREAM,
} from '@gyblos/protocol/constants';
import { buildFreeExecutionRequest } from '@gyblos/protocol/free-execution';
import { catalogDigestV2, signPublicV2 } from '@gyblos/protocol/public-v2';
import { createFreeExecutionClient } from '@gyblos/transport-iroh/free-client';
import { serveIroh } from '@gyblos/transport-iroh/iroh-server';

import { batchDeferred } from './support/batch-deferred';
import { controlFixture } from './support/control-fixture';
import { endpoint, within } from './support/native-fixture';
import { NATIVE_TEST_OPTIONS } from './support/native-runtime';

async function freeSeller(t: TestContext, limits: Partial<TransportLimits>) {
  const seller = await endpoint(undefined, [FREE_STREAM.alpn]);
  const buyers = [await endpoint(), await endpoint()] as const;
  const source = await controlFixture(true);
  const now = Date.now();
  const nodeId = seller.id().toString();
  source.setNow(now);
  source.setReadiness({ observedAt: now, validUntil: now + 20_000 });
  Object.assign(source.catalog, {
    issuedAt: now,
    expiresAt: now + 60_000,
    nodeId,
  });
  source.context.nodeId = nodeId;
  source.context.catalog = await signPublicV2(source.catalog, async (bytes) =>
    Uint8Array.from(
      seller
        .secretKey()
        .sign([...bytes])
        .toBytes(),
    ),
  );
  source.request.params.catalogDigest = await catalogDigestV2(source.catalog);
  const answering = batchDeferred<void>();
  let read = 0;
  const server = serveIroh(
    seller,
    'http://127.0.0.1:1',
    false,
    undefined,
    {
      respond: async () => assert.fail('Only the streaming channel is used.'),
      async stream(_value, _peer, signal) {
        read++;
        answering.resolve();
        await new Promise<void>((resolve) =>
          signal.addEventListener('abort', () => resolve(), { once: true }),
        );
        throw new Error('synthetic stop');
      },
    },
    { ...TRANSPORT_LIMITS, ...limits },
  );
  const ask = async (buyer: Endpoint) => {
    const buyerNodeId = buyer.id().toString();
    source.context.remoteNodeId = buyerNodeId;
    source.request.params.buyerNodeId = buyerNodeId;
    const quote = await createControlQuote(
      source.request,
      source.context,
      source.ownerSigner,
    );
    const client = createFreeExecutionClient(
      buyer,
      seller.addr(),
      { owner: source.context.owner, nodeId },
      { now: () => now, onDelta: async () => {} },
    );
    t.after(() => client.close());
    return client.execute(
      buildFreeExecutionRequest(quote, {
        messages: [{ role: FREE_CHAT_ROLES.USER, content: 'synthetic' }],
        maxTokens: 2,
      }),
    );
  };
  const first = ask(buyers[0]).catch(() => undefined);
  await within(answering.promise);
  t.after(async () => {
    await Promise.all(buyers.map((buyer) => buyer.close()));
    await server.close();
    await first;
  });
  return { seller, other: buyers[1], ask, read: () => read };
}

void test(
  'a free question that finds every place of the seller taken is told busy, not that the seller broke',
  NATIVE_TEST_OPTIONS,
  async (t) => {
    const f = await freeSeller(t, { maxConcurrent: 1 });
    await assert.rejects(within(f.ask(f.other)), {
      code: FREE_EXECUTION_CODES.BUSY,
      remote: true,
      ioFailure: false,
    });
    assert.equal(f.read(), 1);
  },
);

void test(
  'a seller with no room for one more connection says busy to a free question',
  NATIVE_TEST_OPTIONS,
  async (t) => {
    const f = await freeSeller(t, { maxConnections: 1 });
    const connection = await within(
      f.other.connect(f.seller.addr(), [...Buffer.from(FREE_STREAM.alpn)]),
    );
    assert.equal(
      await within(connection.closed()),
      'closed by peer: busy (code 2)',
    );
  },
);
