import assert from 'node:assert/strict';
import { writeFile } from 'node:fs/promises';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { test } from 'node:test';

import { PAID_BUYER } from '@gyblos/buyer/constants';
import { FILE_MODES, MAINNET_USDC, rolePathIn } from '@gyblos/config';
import { createAcceptanceWorkspace } from '@gyblos/lab-harness/acceptance/workspace';
import { BUYER_API } from '@gyblos/protocol/buyer-api';
import {
  BUYER_API_KEYS,
  BUYER_KEY_ACTION,
} from '@gyblos/protocol/buyer-api-keys';
import { P2P_ROLES } from '@gyblos/protocol/constants';

import { CLI_E2E } from '../support/cli-e2e-constants';
import { cliE2eEnvironment, cliE2eRun } from '../support/cli-e2e-process';

const TOKEN = 'gyblos-e2e-token-0123456789abcdefghijklmnop';
const POLICY_ID = '123e4567-e89b-42d3-a456-426614174000';
const KEY_ID = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
const SECRET = `gyb_${'s'.repeat(43)}`;
const PAYER = 'B'.repeat(32);

interface MockKey {
  id: string;
  name: string;
  limitAtomic: string;
  spentAtomic: string;
  settledAtomic: string;
  approvedAtomic: string;
  reservedAtomic: string;
  revoked: boolean;
}

interface MockBuyer {
  port: number;
  requests: string[];
  close(): Promise<void>;
}

async function mockBuyer(): Promise<MockBuyer> {
  const keys: MockKey[] = [];
  const requests: string[] = [];
  const snapshot = () => ({
    version: BUYER_API_KEYS.VERSION,
    scope: { network: 'mainnet', mint: MAINNET_USDC, payer: PAYER },
    keys,
    blocked: false,
  });
  const server: Server = createServer(async (request, response) => {
    const chunks: Buffer[] = [];
    for await (const chunk of request) chunks.push(Buffer.from(chunk));
    const reply = (status: number, value: unknown) => {
      response.writeHead(status, {
        'content-type': 'application/json',
        'cache-control': 'no-store',
      });
      response.end(JSON.stringify(value));
    };
    if (request.headers.authorization !== `Bearer ${TOKEN}`)
      return reply(401, { error: 'unauthorized' });
    if (request.url === BUYER_API.STATUS_PATH && request.method === 'GET') {
      requests.push('status');
      return reply(200, {
        version: BUYER_API.VERSION,
        policyId: POLICY_ID,
        model: 'synthetic-model',
        maxTokens: 1000,
        maxAtomic: '1000000',
        network: 'mainnet',
        mint: MAINNET_USDC,
        payer: PAYER,
      });
    }
    if (request.url === BUYER_API_KEYS.PATH && request.method === 'GET') {
      requests.push('list');
      return reply(200, { snapshot: snapshot() });
    }
    if (request.url === BUYER_API_KEYS.PATH && request.method === 'POST') {
      if (request.headers['if-match'] !== `"${POLICY_ID}"`)
        return reply(412, { error: 'policy changed' });
      const body = JSON.parse(Buffer.concat(chunks).toString('utf8')) as {
        action?: string;
        name?: string;
        limitAtomic?: string;
        id?: string;
      };
      if (
        body.action === BUYER_KEY_ACTION.CREATE &&
        typeof body.name === 'string' &&
        typeof body.limitAtomic === 'string'
      ) {
        requests.push(`create:${body.name}:${body.limitAtomic}`);
        keys.push({
          id: KEY_ID,
          name: body.name,
          limitAtomic: body.limitAtomic,
          spentAtomic: '0',
          settledAtomic: '0',
          approvedAtomic: '0',
          reservedAtomic: '0',
          revoked: false,
        });
        return reply(200, {
          snapshot: snapshot(),
          created: { id: KEY_ID, secret: SECRET },
        });
      }
      if (
        body.action === BUYER_KEY_ACTION.REVOKE &&
        typeof body.id === 'string'
      ) {
        requests.push(`revoke:${body.id}`);
        const found = keys.find((key) => key.id === body.id);
        if (found) found.revoked = true;
        return reply(200, { snapshot: snapshot() });
      }
      return reply(400, { error: 'invalid' });
    }
    return reply(404, { error: 'not found' });
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address() as AddressInfo;
  return {
    port,
    requests,
    close: () =>
      new Promise<void>((resolve, reject) =>
        server.close((error) => (error ? reject(error) : resolve())),
      ),
  };
}

void test(
  'buyer keys list, create and revoke talk to the running buyer endpoint with the operator token',
  { timeout: CLI_E2E.caseMs },
  async () => {
    const workspace = await createAcceptanceWorkspace();
    const buyer = await mockBuyer();
    try {
      const options = {
        cwd: workspace.root,
        env: cliE2eEnvironment(workspace.environment),
      };
      const port = String(buyer.port);

      const noToken = await cliE2eRun(
        ['buyer', 'keys', 'list', '--port', port],
        options,
      );
      assert.equal(noToken.code, 1);
      assert.match(noToken.stderr, /No operator token found/);

      await writeFile(
        rolePathIn(
          workspace.environment,
          P2P_ROLES.BUYER,
          PAID_BUYER.tokenFile,
        ),
        TOKEN,
        { mode: FILE_MODES.privateFile },
      );

      const empty = await cliE2eRun(
        ['buyer', 'keys', 'list', '--port', port, '--json'],
        options,
      );
      assert.equal(empty.code, 0, empty.stderr || empty.stdout);
      const emptyDocument = JSON.parse(empty.stdout) as {
        snapshot: { keys: unknown[]; blocked: boolean };
      };
      assert.deepEqual(emptyDocument.snapshot.keys, []);
      assert.equal(emptyDocument.snapshot.blocked, false);

      const created = await cliE2eRun(
        [
          'buyer',
          'keys',
          'create',
          'my-key',
          '--limit',
          '5',
          '--port',
          port,
          '--json',
        ],
        options,
      );
      assert.equal(created.code, 0, created.stderr || created.stdout);
      const createdDocument = JSON.parse(created.stdout) as {
        id: string;
        secret: string;
        name: string;
        limitAtomic: string;
      };
      assert.equal(createdDocument.id, KEY_ID);
      assert.equal(createdDocument.secret, SECRET);
      assert.equal(createdDocument.name, 'my-key');
      assert.equal(createdDocument.limitAtomic, '5000000');
      assert.deepEqual(buyer.requests, [
        'list',
        'status',
        'create:my-key:5000000',
      ]);

      const human = await cliE2eRun(
        ['buyer', 'keys', 'list', '--port', port],
        options,
      );
      assert.equal(human.code, 0, human.stderr || human.stdout);
      assert.match(human.stdout, /my-key/);
      assert.match(human.stdout, /active/);

      const revoked = await cliE2eRun(
        ['buyer', 'keys', 'revoke', KEY_ID, '--port', port, '--json'],
        options,
      );
      assert.equal(revoked.code, 0, revoked.stderr || revoked.stdout);
      assert.deepEqual(JSON.parse(revoked.stdout), { revoked: KEY_ID });
      assert.deepEqual(buyer.requests, [
        'list',
        'status',
        'create:my-key:5000000',
        'list',
        'status',
        `revoke:${KEY_ID}`,
      ]);

      const afterRevoke = await cliE2eRun(
        ['buyer', 'keys', 'list', '--port', port],
        options,
      );
      assert.equal(
        afterRevoke.code,
        0,
        afterRevoke.stderr || afterRevoke.stdout,
      );
      assert.match(afterRevoke.stdout, /revoked/);
    } finally {
      await buyer.close();
      await workspace.close();
    }
  },
);

void test(
  'buyer keys refuses bad usage before touching the buyer endpoint',
  { timeout: CLI_E2E.caseMs },
  async () => {
    const workspace = await createAcceptanceWorkspace();
    const buyer = await mockBuyer();
    try {
      const options = {
        cwd: workspace.root,
        env: cliE2eEnvironment(workspace.environment),
      };
      const port = String(buyer.port);
      await writeFile(
        rolePathIn(
          workspace.environment,
          P2P_ROLES.BUYER,
          PAID_BUYER.tokenFile,
        ),
        TOKEN,
        { mode: FILE_MODES.privateFile },
      );

      const bare = await cliE2eRun(['buyer', 'keys'], options);
      assert.equal(bare.code, 1);
      assert.match(bare.stderr, /Usage: gyblos buyer keys/);
      const unknown = await cliE2eRun(['buyer', 'keys', 'bogus'], options);
      assert.equal(unknown.code, 1);
      const noName = await cliE2eRun(['buyer', 'keys', 'create'], options);
      assert.equal(noName.code, 1);
      const noId = await cliE2eRun(['buyer', 'keys', 'revoke'], options);
      assert.equal(noId.code, 1);
      const badLimit = await cliE2eRun(
        ['buyer', 'keys', 'create', 'my-key', '--limit', 'abc'],
        options,
      );
      assert.equal(badLimit.code, 1);
      const badPort = await cliE2eRun(
        ['buyer', 'keys', 'list', '--port', '99999'],
        options,
      );
      assert.equal(badPort.code, 1);
      const badFlag = await cliE2eRun(
        ['buyer', 'keys', 'list', '--bogus'],
        options,
      );
      assert.equal(badFlag.code, 1);
      assert.deepEqual(buyer.requests, []);
    } finally {
      await buyer.close();
      await workspace.close();
    }
  },
);
