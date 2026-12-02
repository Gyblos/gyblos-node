import assert from 'node:assert/strict';
import test, { type TestContext } from 'node:test';

import { DEVNET_GENESIS, MAINNET_GENESIS } from '@gyblos/config/network';
import {
  INDEX_ERRORS,
  INDEX_STATUS,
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
