import assert from 'node:assert/strict';
import test, { type TestContext } from 'node:test';

import {
  DEVNET_GENESIS,
  MAINNET_GENESIS,
  SOLANA_NETWORK_CAIP2,
  SOLANA_NETWORKS,
  SOLANA_PRICE_MINTS,
} from '@gyblos/config/network';
import {
  DISCOVERY_PUBLISH_ALLOWLIST_BINDING,
  INDEX_ERRORS,
  INDEX_STATUS,
  PUBLISH_MODES,
  REGISTRATION,
} from '@gyblos/discovery-index/constants';
import { createD1RegistrationStore } from '@gyblos/discovery-index/registration-store-d1';
import { inviteHash } from '@gyblos/discovery-index/registrations';
import { createWorker } from '@gyblos/discovery-index/worker';
import {
  DEVNET_IDENTITY_REGISTRY,
  MAINNET_IDENTITY_REGISTRY,
} from '@gyblos/identity/registry';

import { createSqliteD1 } from './support/d1-sqlite';
import {
  allLimiters,
  allow,
  CLIENT_IP,
  expectError,
  INDEX_ORIGIN,
  indexNode,
} from './support/discovery-index-fixture';
import { inviteCode } from './support/registration-fixture';

const RPC_URL = 'https://rpc.example.com/v2/key';

function stubRpc(context: TestContext, genesis: string) {
  const programs: unknown[] = [];
  context.mock.method(
    globalThis,
    'fetch',
    async (_url: string, init: RequestInit) => {
      const request: unknown = JSON.parse(String(init.body));
      assert.ok(request && typeof request === 'object');
      const method: unknown = Reflect.get(request, 'method');
      const params: unknown = Reflect.get(request, 'params');
      if (method === 'getProgramAccounts' && Array.isArray(params))
        programs.push(params[0]);
      return Response.json({
        jsonrpc: '2.0',
        id: Reflect.get(request, 'id'),
        result: method === 'getGenesisHash' ? genesis : [],
      });
    },
  );
  return programs;
}

async function register(context: TestContext, network: string | undefined) {
  const db = await createSqliteD1();
  if (!db) {
    context.skip('node:sqlite unavailable');
    return undefined;
  }
  const code = inviteCode();
  const now = Date.now();
  await createD1RegistrationStore(db).createInvite({
    inviteHash: await inviteHash(code),
    contact: 'seller@example.com',
    createdAt: now,
    expiresAt: now + REGISTRATION.inviteLifetimeMs,
  });
  return createWorker().fetch(
    new Request(`${INDEX_ORIGIN}/v1/registrations`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ invite: code, nodeId: indexNode().nodeId }),
    }),
    {
      DISCOVERY_DB: db,
      ...allLimiters(),
      DISCOVERY_SOLANA_RPC_URL: RPC_URL,
      ...(network === undefined ? {} : { DISCOVERY_NETWORK: network }),
    },
  );
}

void test('DISCOVERY_NETWORK=mainnet reads the mainnet 8004 registry', async (context) => {
  const programs = stubRpc(context, MAINNET_GENESIS);
  const response = await register(context, 'mainnet');
  if (!response) return;
  await expectError(
    response,
    INDEX_STATUS.FORBIDDEN,
    INDEX_ERRORS.IDENTITY_NOT_REGISTERED,
  );
  assert.ok(programs.length > 0);
  for (const program of programs)
    assert.equal(program, MAINNET_IDENTITY_REGISTRY.program);
});

for (const network of [undefined, 'devnet'])
  void test(`DISCOVERY_NETWORK=${String(network)} reads the devnet 8004 registry`, async (context) => {
    const programs = stubRpc(context, DEVNET_GENESIS);
    const response = await register(context, network);
    if (!response) return;
    await expectError(
      response,
      INDEX_STATUS.FORBIDDEN,
      INDEX_ERRORS.IDENTITY_NOT_REGISTERED,
    );
    assert.ok(programs.length > 0);
    for (const program of programs)
      assert.equal(program, DEVNET_IDENTITY_REGISTRY.program);
  });

for (const network of ['testnet', 'Mainnet', ''])
  void test(`DISCOVERY_NETWORK=${JSON.stringify(network)} leaves registrations at 503`, async (context) => {
    const programs = stubRpc(context, DEVNET_GENESIS);
    const response = await register(context, network);
    if (!response) return;
    await expectError(
      response,
      INDEX_STATUS.SERVICE_UNAVAILABLE,
      INDEX_ERRORS.UNAVAILABLE,
    );
    assert.deepEqual(programs, []);
  });

void test('a mainnet Worker on a devnet RPC leaves registrations at 503', async (context) => {
  const programs = stubRpc(context, DEVNET_GENESIS);
  const response = await register(context, 'mainnet');
  if (!response) return;
  await expectError(
    response,
    INDEX_STATUS.SERVICE_UNAVAILABLE,
    INDEX_ERRORS.UNAVAILABLE,
  );
  assert.deepEqual(programs, []);
});

async function publishBindings(
  context: TestContext,
  network: string | undefined,
  allowlist: string,
) {
  const db = await createSqliteD1();
  if (!db) {
    context.skip('node:sqlite unavailable');
    return undefined;
  }
  return {
    DISCOVERY_DB: db,
    ...allLimiters(allow),
    [DISCOVERY_PUBLISH_ALLOWLIST_BINDING]: allowlist,
    ...(network === undefined ? {} : { DISCOVERY_NETWORK: network }),
  };
}

const publish = (record: unknown) =>
  new Request(`${INDEX_ORIGIN}/v1/records`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'CF-Connecting-IP': CLIENT_IP,
    },
    body: JSON.stringify({ record }),
  });

const publishMode = async (
  worker: ReturnType<typeof createWorker>,
  bindings: object,
) => {
  const health: unknown = await (
    await worker.fetch(new Request(`${INDEX_ORIGIN}/v1/health`), bindings)
  ).json();
  assert.ok(health && typeof health === 'object');
  return Reflect.get(health, 'publish');
};

for (const network of ['mainnet', 'Mainnet', 'testnet'])
  void test(`DISCOVERY_NETWORK=${network} never opens publishing with *`, async (context) => {
    const bindings = await publishBindings(context, network, '*');
    if (!bindings) return;
    const worker = createWorker();
    assert.equal(await publishMode(worker, bindings), PUBLISH_MODES.REGISTERED);
    await expectError(
      await worker.fetch(
        publish(indexNode().catalog(1, { issuedAt: Date.now() })),
        bindings,
      ),
      INDEX_STATUS.FORBIDDEN,
      INDEX_ERRORS.PUBLISH_NOT_ALLOWED,
    );
  });

for (const network of [undefined, 'devnet'])
  void test(`DISCOVERY_NETWORK=${String(network)} keeps * as open publishing`, async (context) => {
    const bindings = await publishBindings(context, network, '*');
    if (!bindings) return;
    assert.equal(
      await publishMode(createWorker(), bindings),
      PUBLISH_MODES.OPEN,
    );
  });

void test('a mainnet Worker keeps a listed allowlist', async (context) => {
  const listed = indexNode();
  const bindings = await publishBindings(context, 'mainnet', listed.nodeId);
  if (!bindings) return;
  const worker = createWorker();
  assert.equal(await publishMode(worker, bindings), PUBLISH_MODES.ALLOWLIST);
  assert.equal(
    (
      await worker.fetch(
        publish(
          listed.catalog(1, {
            issuedAt: Date.now(),
            network: SOLANA_NETWORK_CAIP2[SOLANA_NETWORKS.MAINNET],
            asset: SOLANA_PRICE_MINTS[SOLANA_NETWORKS.MAINNET][0],
          }),
        ),
        bindings,
      )
    ).status,
    201,
  );
});
