import assert from 'node:assert/strict';
import { test } from 'node:test';

import { CLI_E2E } from '../support/cli-e2e-constants';
import { cliE2eHost } from '../support/cli-e2e-host';
import { NATIVE_CAPABILITY } from '../support/native-runtime';

interface Envelope {
  ok: boolean;
  code?: string;
  data?: {
    id?: string;
    secret?: string;
    name?: string;
    limitAtomic?: string;
    revoked?: string;
    snapshot?: {
      keys?: {
        id: string;
        name: string;
        limitAtomic: string;
        revoked: boolean;
      }[];
    };
  };
}

void test(
  'buyer keys create, list and revoke work against the real buyer and the key authenticates until revoked',
  { skip: NATIVE_CAPABILITY.transportSkip, timeout: CLI_E2E.hostMs },
  async () => {
    const host = await cliE2eHost();
    try {
      const seller = await host.seller();
      const buyer = await host.buyer([seller]);
      await buyer.start();

      const empty = await buyer.run(['buyer', 'keys', 'list', '--json']);
      assert.equal(empty.code, 0, empty.stderr || empty.stdout);
      const emptyDocument = JSON.parse(empty.stdout) as Envelope;
      assert.equal(emptyDocument.ok, true);
      assert.deepEqual(emptyDocument.data?.snapshot?.keys, []);

      const created = await buyer.run([
        'buyer',
        'keys',
        'create',
        'my-key',
        '--limit',
        '5',
        '--json',
      ]);
      assert.equal(created.code, 0, created.stderr || created.stdout);
      const createdDocument = JSON.parse(created.stdout) as Envelope;
      assert.equal(createdDocument.ok, true);
      const id = createdDocument.data?.id;
      const secret = createdDocument.data?.secret;
      assert.ok(id, 'expected the full key id in the create output');
      assert.ok(secret, 'expected the key secret in the create output');
      assert.equal(createdDocument.data?.name, 'my-key');
      assert.equal(createdDocument.data?.limitAtomic, '5000000');

      const models = await fetch(`${buyer.url}/v1/models`, {
        headers: { authorization: `Bearer ${secret}` },
      });
      assert.equal(models.status, 200);
      await models.body?.cancel();

      const list = await buyer.run(['buyer', 'keys', 'list']);
      assert.equal(list.code, 0, list.stderr || list.stdout);
      assert.ok(
        list.stdout.includes(id),
        `expected the full key id in: ${list.stdout}`,
      );
      assert.ok(
        list.stdout.includes('Limit: 5 USDC'),
        `expected the USDC limit in: ${list.stdout}`,
      );
      assert.ok(
        list.stdout.includes('my-key'),
        `expected the key name in: ${list.stdout}`,
      );

      const second = await buyer.run([
        'buyer',
        'keys',
        'create',
        'second-key',
        '--json',
      ]);
      assert.equal(second.code, 0, second.stderr || second.stdout);
      const secondDocument = JSON.parse(second.stdout) as Envelope;
      assert.equal(secondDocument.ok, true);
      const secondId = secondDocument.data?.id;
      assert.ok(secondId);

      const freeList = await buyer.run(['buyer', 'keys', 'list']);
      assert.equal(freeList.code, 0, freeList.stderr || freeList.stdout);
      assert.ok(
        freeList.stdout.includes('Limit: free models only'),
        `expected the free-models limit in: ${freeList.stdout}`,
      );

      const revoked = await buyer.run([
        'buyer',
        'keys',
        'revoke',
        id,
        '--json',
      ]);
      assert.equal(revoked.code, 0, revoked.stderr || revoked.stdout);
      const revokedDocument = JSON.parse(revoked.stdout) as Envelope;
      assert.equal(revokedDocument.ok, true);
      assert.equal(revokedDocument.data?.revoked, id);

      const refused = await fetch(`${buyer.url}/v1/models`, {
        headers: { authorization: `Bearer ${secret}` },
      });
      assert.equal(refused.status, 401);
      await refused.body?.cancel();

      const afterRevoke = await buyer.run(['buyer', 'keys', 'list']);
      assert.equal(
        afterRevoke.code,
        0,
        afterRevoke.stderr || afterRevoke.stdout,
      );
      assert.ok(
        afterRevoke.stdout.includes('revoked'),
        `expected the revoked state in: ${afterRevoke.stdout}`,
      );

      const extra = await buyer.run(['buyer', 'keys', 'create', 'my', 'key']);
      assert.equal(extra.code, 1);
      const extraList = await buyer.run(['buyer', 'keys', 'list', 'extra']);
      assert.equal(extraList.code, 1);

      assert.equal(host.externalBlocked(), false);
    } finally {
      await host.close();
    }
  },
);

void test(
  'buyer keys refuses usage errors before touching the real buyer',
  { skip: NATIVE_CAPABILITY.transportSkip, timeout: CLI_E2E.hostMs },
  async () => {
    const host = await cliE2eHost();
    try {
      const seller = await host.seller();
      const buyer = await host.buyer([seller]);
      await buyer.start();

      const bare = await buyer.run(['buyer', 'keys']);
      assert.equal(bare.code, 1);
      assert.match(bare.stderr, /Usage: gyblos buyer keys/);
      const unknown = await buyer.run(['buyer', 'keys', 'bogus']);
      assert.equal(unknown.code, 1);
      const noName = await buyer.run(['buyer', 'keys', 'create']);
      assert.equal(noName.code, 1);
      const noId = await buyer.run(['buyer', 'keys', 'revoke']);
      assert.equal(noId.code, 1);
      const badLimit = await buyer.run([
        'buyer',
        'keys',
        'create',
        'my-key',
        '--limit',
        'abc',
      ]);
      assert.equal(badLimit.code, 1);
      const badFlag = await buyer.run(['buyer', 'keys', 'list', '--bogus']);
      assert.equal(badFlag.code, 1);
      const removedPort = await buyer.run([
        'buyer',
        'keys',
        'list',
        '--port',
        '4031',
      ]);
      assert.equal(removedPort.code, 1);

      const list = await buyer.run(['buyer', 'keys', 'list', '--json']);
      assert.equal(list.code, 0, list.stderr || list.stdout);
      const document = JSON.parse(list.stdout) as Envelope;
      assert.equal(document.ok, true);
      assert.deepEqual(document.data?.snapshot?.keys, []);
    } finally {
      await host.close();
    }
  },
);
