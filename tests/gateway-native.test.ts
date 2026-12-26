import assert from 'node:assert/strict';
import { mkdtemp } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';

import { startFreeBuyer } from '@gyblos/buyer/free-startup';
import type { BuyerSelectionConfig } from '@gyblos/buyer/selection-config';
import { ROLE_FILES, rolePathIn } from '@gyblos/config/home';
import { SOLANA_NETWORKS } from '@gyblos/config/network';
import { SELLER_BADGES } from '@gyblos/core/constants';
import { FreeSellerLedger } from '@gyblos/core/free-admission';
import { buyerIdentity, execution } from '@gyblos/gateway/host';
import { signInAcceptanceBuyer } from '@gyblos/lab-harness/acceptance/buyer-session';
import { createSellerControlService } from '@gyblos/node/control';
import { prepareSellerFreeExecution } from '@gyblos/node/free-execution';
import { sellerLimits } from '@gyblos/node/node-config-limits';
import { createSellerRecords } from '@gyblos/node/public-records';
import { serveSellerTransport } from '@gyblos/node/seller-transport';
import {
  CONTROL_ALPN,
  FREE_EXECUTION,
  FREE_STREAM,
} from '@gyblos/protocol/constants';
import { signPublicV2 } from '@gyblos/protocol/public-v2';

import { writeBuyerConfig } from './support/buyer-config';
import { freeSellerFixture } from './support/free-seller';
import { asMap, setupConsole } from './support/gateway';
import { endpoint, within } from './support/native-fixture';
import { NATIVE_CAPABILITY } from './support/native-runtime';

async function nativeSeller() {
  const fixture = await freeSellerFixture();
  const source = fixture.source;
  const now = Date.now();
  source.setNow(now);
  fixture.setNow(now);
  source.setReadiness({ observedAt: now, validUntil: now + 20000 });
  const seller = await endpoint();

  seller.setAlpns(
    [CONTROL_ALPN, FREE_EXECUTION.alpn, FREE_STREAM.alpn].map((value) => [
      ...Buffer.from(value),
    ]),
  );
  source.catalog.nodeId = seller.id().toString();
  source.catalog.issuedAt = now;
  source.catalog.expiresAt = now + 60000;
  source.context.nodeId = source.catalog.nodeId;
  source.context.endpoint = {
    relayUrl: null,
    directAddresses: seller.addr().directAddresses(),
  };
  source.context.relayOnly = false;
  const signer = async (bytes: Uint8Array<ArrayBuffer>) =>
    Uint8Array.from(
      seller
        .secretKey()
        .sign([...bytes])
        .toBytes(),
    );
  source.context.catalog = await signPublicV2(source.catalog, signer);
  let sequence = source.catalog.sequence;
  const records = await createSellerRecords({
    template: () => source.catalog,
    signer,
    now: source.context.now,
    validUntil: () => source.context.readiness().validUntil,
    sequence: {
      next: async (minimum = 0) => {
        sequence = Math.max(sequence, minimum) + 1;
        return sequence;
      },
    },
  });
  source.context.catalog = records.current();
  const server = serveSellerTransport(
    seller,
    {
      control: createSellerControlService({
        context: source.context,
        ownerSigner: source.ownerSigner,
        nodeSigner: signer,
        records,
      }),
      free: prepareSellerFreeExecution({
        ...fixture.options,
        engine: {
          ...fixture.options.engine,
          async generate(input) {
            const answer = await fixture.options.engine.generate(input);
            await input.onText?.(answer.text);
            return answer;
          },
          capabilities: () => fixture.options.capabilities,
        },
        nodeId: seller.id().toString(),
        catalog: records.current(),
        now: Date.now,
        ledger: new FreeSellerLedger(now - 1, sellerLimits().maxFreeBuyers),
      }),
    },
    { relayOnly: false, limits: sellerLimits() },
  );
  const {
    buyer: _buyer,
    buyerNodeId: _nodeId,
    catalogDigest: _digest,
    ...request
  } = source.request.params;
  const config: BuyerSelectionConfig = {
    request: {
      ...request,
      maxTokens: 10,
      priceCeilings: { inputAtomicPerMtok: '0', outputAtomicPerMtok: '0' },
      lowestReasoning: null,
      minimumBadge: SELLER_BADGES.DECLARED_USAGE,
      retention: [source.catalog.dataPolicy.retention],
    },
    sellers: [
      {
        owner: source.catalog.owner,
        nodeId: source.catalog.nodeId,
        relayUrl: null,
        directAddresses: seller.addr().directAddresses(),
      },
    ],
  };

  return { config, server, fixture };
}
void test(
  'hosted chat reaches the pinned Iroh seller with a verified free quote through the wallet-free buyer',
  { skip: NATIVE_CAPABILITY.transportSkip },
  async (t) => {
    const original = { ...process.env };
    const root = await mkdtemp(join(tmpdir(), 'gateway-native-'));
    process.env.GYBLOS_HOME = join(root, 'user');
    process.env.GYBLOS_LAB_HOME = join(root, 'lab');
    delete process.env.GYBLOS_CONFIG;
    let buyer: Awaited<ReturnType<typeof startFreeBuyer>> | undefined;
    t.after(async () => {
      try {
        await buyer?.close();
      } finally {
        for (const name of [
          'GYBLOS_HOME',
          'GYBLOS_LAB_HOME',
          'GYBLOS_CONFIG',
        ]) {
          const value = original[name];
          if (value === undefined) delete process.env[name];
          else process.env[name] = value;
        }
      }
    });
    const { config, server, fixture } = await nativeSeller();
    t.after(() => server.close());
    await buyerIdentity('42', SOLANA_NETWORKS.MAINNET);
    await writeBuyerConfig(
      rolePathIn(process.env, 'buyer', ROLE_FILES.buyerConfig),
      config,
    );
    await signInAcceptanceBuyer();
    const { selection } = config.request;
    const target = {
      id: selection.modelId,
      node: config.sellers[0]!.nodeId,
      variant: selection.variant,
      quantization: selection.quantization,
    };
    const list = async () => [
      { ...target, trial: false, priceCeilings: config.request.priceCeilings },
    ];
    const host = await startFreeBuyer({
      port: 0,
      bind: async (bytes) => endpoint(bytes),
      execution: execution([target], list),
    });
    buyer = host;
    const { db, request, session } = await setupConsole({
      bridge: async (account, command, body, signal) => {
        if (command === 'start')
          return Response.json({ userCode: 'DEMO-1234', expiresIn: 900 });
        if (command === 'poll') return Response.json({ accountId: account.id });
        assert.equal(command, 'chat');
        return host.chat.request(host.url, {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify(body),
          signal,
        });
      },
    });
    t.after(() => db.raw.close());
    const cookie = await session();
    const key = await asMap(
      await request(
        '/api/console/keys',
        { name: 'Native', external: false, limit: 10 },
        cookie,
      ),
    );
    const body = {
      model: target.id,
      messages: [{ role: 'user', content: 'hello' }],
      max_tokens: 10,
    };
    const response = await within(
      request('/v1/chat/completions', body, '', String(key.secret)),
    );
    assert.equal(response.status, 200);
    const result = await asMap(response);
    assert.ok(Array.isArray(result.choices));
    assert.equal(result.choices[0].message.content, 'answer');
    assert.equal(fixture.calls(), 1);
    const stream = await within(
      request(
        '/v1/chat/completions',
        { ...body, stream: true },
        '',
        String(key.secret),
      ),
    );
    assert.equal(stream.status, 200);
    assert.ok(
      stream.headers.get('content-type')?.startsWith('text/event-stream'),
    );
    const data = await within(stream.text());
    assert.match(data, /data: \[DONE\]/);
    assert.match(data, /answer/);
    assert.equal(fixture.calls(), 2);
    const stats = await asMap(
      await request('/api/console/summary', undefined, cookie),
    );
    assert.ok(Array.isArray(stats.recent));
    assert.equal(stats.recent.length, 2);
    assert.equal(stats.recent[0].status, 'ok');
    assert.equal(typeof stats.recent[0].output, 'number');
    assert.equal(stats.recent[0].model, target.id);
    assert.ok(!JSON.stringify(stats).includes('hello'));
  },
);
