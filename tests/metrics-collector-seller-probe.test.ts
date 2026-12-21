import assert from 'node:assert/strict';
import test from 'node:test';

import {
  COLLECTOR_DB_BINDING,
  COLLECTOR_LIMITERS,
  SELLER_PROBES_BINDING,
} from '@gyblos/metrics-collector/constants';
import { createD1Storage } from '@gyblos/metrics-collector/storage-d1';
import { createWorker } from '@gyblos/metrics-collector/worker';
import {
  ENGINE_KINDS,
  P2P_ROLES,
  type P2PRole,
} from '@gyblos/protocol/constants';
import {
  OBSERVATION_UPLOAD,
  signObservationUpload,
} from '@gyblos/protocol/observation-upload';
import {
  RECEIPT_UPLOAD_ARCHES,
  RECEIPT_UPLOAD_CLIENTS,
  RECEIPT_UPLOAD_PLATFORMS,
} from '@gyblos/protocol/receipt-upload';

import {
  COLLECTOR_CLIENT_IP,
  fakeLimiter,
  responseJson,
  signUpload,
  testCollector,
} from './support/metrics-collector';
import { createCollectorD1 } from './support/metrics-collector-d1';
import { receiptSigner } from './support/receipt-fixture';
import {
  buyerUpload,
  freePair,
  sellerUpload,
  T0,
} from './support/receipt-upload';

const ORIGIN = 'https://collector.test';

type Signer = ReturnType<typeof receiptSigner>;

function completed(
  buyerNodeId: string,
  sellerNodeId: string,
  role: P2PRole,
  at = T0,
) {
  return {
    type: 'completed',
    at: at - 10,
    role,
    requestId: '33'.repeat(16),
    buyerNodeId,
    sellerNodeId,
    engineKind: role === P2P_ROLES.SELLER ? ENGINE_KINDS.OLLAMA : null,
    selection: {
      modelId: 'synthetic/model',
      variant: null,
      quantization: null,
    },
    streaming: true,
    usage: { inputTokens: 3, outputTokens: 4, reasoningTokens: null },
    sizes: { inputBytes: 5, outputBytes: 6, inputChars: 5, outputChars: 6 },
    totalMs: 2400,
    finishReason: 'stop',
  };
}

async function observationBody(
  signer: Signer,
  role: P2PRole,
  event: object,
  sentAt = T0,
) {
  return JSON.stringify(
    await signObservationUpload(
      {
        version: OBSERVATION_UPLOAD.version,
        uploaderNodeId: signer.nodeId,
        role,
        client: {
          kind:
            role === P2P_ROLES.BUYER
              ? RECEIPT_UPLOAD_CLIENTS.BUYER_DESKTOP
              : RECEIPT_UPLOAD_CLIENTS.SELLER_NODE,
          appVersion: '0.1.0-beta.12',
          platform: RECEIPT_UPLOAD_PLATFORMS.LINUX,
          arch: RECEIPT_UPLOAD_ARCHES.X64,
        },
        sentAt,
        nonce: 'ab'.repeat(OBSERVATION_UPLOAD.nonceBytes),
        events: [JSON.parse(JSON.stringify(event)) as Record<string, unknown>],
      },
      signer.sign,
    ),
  );
}

async function scenario(probes: (pair: { probe: Signer }) => string[]) {
  const database = createCollectorD1();
  const seller = receiptSigner();
  const probe = receiptSigner();
  const { app } = testCollector(createD1Storage(database), {
    sellerProbes: probes({ probe }),
  });
  const post = async (route: string, body: string) => {
    const response = await app.request(`${ORIGIN}${route}`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body,
    });
    return responseJson(response);
  };
  const { receipt } = await freePair(seller, probe);
  const answers = [
    await post(
      '/v1/observations',
      await observationBody(
        probe,
        P2P_ROLES.BUYER,
        completed(probe.nodeId, seller.nodeId, P2P_ROLES.BUYER),
      ),
    ),
    await post(
      '/v1/observations',
      await observationBody(
        seller,
        P2P_ROLES.SELLER,
        completed(probe.nodeId, seller.nodeId, P2P_ROLES.SELLER),
      ),
    ),
    await post(
      '/v1/receipts',
      JSON.stringify(
        await signUpload(
          { ...sellerUpload(seller.nodeId, receipt), nonce: 'ef'.repeat(16) },
          seller.sign,
        ),
      ),
    ),
    await post(
      '/v1/receipts',
      JSON.stringify(
        await signUpload(
          { ...buyerUpload(probe.nodeId, receipt), nonce: 'cd'.repeat(16) },
          probe.sign,
        ),
      ),
    ),
  ];
  const rows = (table: string) =>
    Number(database.rows(`SELECT count(*) AS n FROM ${table}`)[0]!.n);
  return {
    answers: answers.map(({ status, body }) => ({
      status,
      accepted: Reflect.get(body as object, 'accepted'),
    })),
    stored: {
      probe: rows('collector_probe_observations'),
      observations: rows('collector_observations'),
      receipts: rows('collector_receipts'),
      reports: rows('collector_reports'),
      envelopes: rows('collector_envelopes'),
    },
  };
}

const ACCEPTED = Array(4).fill({ status: 200, accepted: 1 });

void test('a configured probe stores its observations apart and nothing about its requests reaches real use, with the same answers', async () => {
  const { answers, stored } = await scenario(({ probe }) => [probe.nodeId]);
  assert.deepEqual(answers, ACCEPTED);
  assert.deepEqual(stored, {
    probe: 1,
    observations: 0,
    receipts: 0,
    reports: 0,
    envelopes: 4,
  });
});

void test('a buyer not configured as a probe is stored as real use, whatever else is configured', async () => {
  for (const probes of [() => [], () => ['99'.repeat(32)]]) {
    const { answers, stored } = await scenario(probes);
    assert.deepEqual(answers, ACCEPTED);
    assert.deepEqual(stored, {
      probe: 0,
      observations: 2,
      receipts: 1,
      reports: 2,
      envelopes: 4,
    });
  }
});

void test('the worker reads the probe NodeIds from its secret, ignoring entries that are not NodeIds', async () => {
  const database = createCollectorD1();
  const probe = receiptSigner();
  const now = Date.now();
  const bindings = {
    [COLLECTOR_DB_BINDING]: database,
    [SELLER_PROBES_BINDING]: ` not-a-node-id , ${probe.nodeId} ,`,
    ...Object.fromEntries(
      Object.values(COLLECTOR_LIMITERS).map((name) => [name, fakeLimiter()]),
    ),
  };
  const response = await createWorker().fetch(
    new Request(`${ORIGIN}/v1/observations`, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        'cf-connecting-ip': COLLECTOR_CLIENT_IP,
      },
      body: await observationBody(
        probe,
        P2P_ROLES.BUYER,
        completed(probe.nodeId, '11'.repeat(32), P2P_ROLES.BUYER, now),
        now,
      ),
    }),
    bindings,
  );
  assert.equal(response.status, 200);
  const rows = (table: string) =>
    Number(database.rows(`SELECT count(*) AS n FROM ${table}`)[0]!.n);
  assert.deepEqual(
    [rows('collector_probe_observations'), rows('collector_observations')],
    [1, 0],
  );
});

void test('an upload mixing probe and real requests keeps exactly the real ones and answers for every item', async () => {
  const database = createCollectorD1();
  const seller = receiptSigner();
  const probe = receiptSigner();
  const buyer = receiptSigner();
  const { app } = testCollector(createD1Storage(database), {
    sellerProbes: [probe.nodeId],
  });
  const post = async (route: string, body: string) =>
    responseJson(
      await app.request(`${ORIGIN}${route}`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body,
      }),
    );
  const probed = (await freePair(seller, probe)).receipt;
  const real = (await freePair(seller, buyer)).receipt;
  const upload = sellerUpload(seller.nodeId, real);
  const item = upload.items[0]!;
  const receipts = await post(
    '/v1/receipts',
    JSON.stringify(
      await signUpload(
        {
          ...upload,
          nonce: 'ef'.repeat(16),
          items: [{ ...item, receipt: probed }, item],
        },
        seller.sign,
      ),
    ),
  );
  const observations = await post(
    '/v1/observations',
    await observationBody(
      seller,
      P2P_ROLES.SELLER,
      completed(probe.nodeId, seller.nodeId, P2P_ROLES.SELLER),
      T0 + 1,
    ),
  );
  const asSeller = await post(
    '/v1/observations',
    await observationBody(
      probe,
      P2P_ROLES.SELLER,
      completed(buyer.nodeId, probe.nodeId, P2P_ROLES.SELLER),
    ),
  );
  assert.deepEqual(
    [receipts, observations, asSeller].map(({ status, body }) => [
      status,
      Reflect.get(body as object, 'accepted'),
    ]),
    [
      [200, 2],
      [200, 1],
      [200, 1],
    ],
  );
  assert.deepEqual(
    database
      .rows('SELECT buyer_node_id FROM collector_receipts')
      .map((row) => row.buyer_node_id),
    [buyer.nodeId],
  );
  assert.deepEqual(
    database
      .rows('SELECT seller_node_id FROM collector_observations')
      .map((row) => row.seller_node_id),
    [probe.nodeId],
  );
  assert.equal(
    Number(
      database.rows(
        'SELECT count(*) AS n FROM collector_probe_observations',
      )[0]!.n,
    ),
    0,
  );
});
