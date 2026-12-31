import assert from 'node:assert/strict';
import { mkdtempDisposable } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test, type TestContext } from 'node:test';

import { record } from '@gyblos/gateway/contract';

import { sampleChat } from '../support/gateway';
import {
  account,
  agentCounts,
  connect,
  consoleRequest,
  githubSession,
  object,
} from './gateway-workerd-client';
import {
  api,
  consoleOrigin,
  migrate,
  startWorker,
} from './gateway-workerd-runtime';

async function exercise(
  owner: Awaited<ReturnType<typeof account>>,
  n: number,
  reserved: string[],
) {
  const catalog = await object(await owner.models());
  assert.equal(catalog.shared, true);
  assert.equal(catalog.connected, true);
  assert.equal(catalog.loginRequired, false);
  assert.ok(
    Array.isArray(catalog.data) &&
      catalog.data.some(
        (item: unknown) =>
          record(item) &&
          item.id === sampleChat.model &&
          item.funding === 'free',
      ),
  );
  const result = await object(await owner.ask(sampleChat));
  assert.ok(Array.isArray(result.choices) && result.choices.length === 1);
  const summary = await object(await owner.call('summary'));
  const recent: unknown = summary.recent;
  assert.ok(Array.isArray(recent) && recent.length === 1);
  const row: unknown = recent[0];
  assert.ok(record(row) && row.keyId === owner.keyId);
  assert.equal(row.input, n * 7);
  assert.equal(row.output, n * 3);
  assert.equal(row.heldMicros, 0);
  assert.equal(row.costMicros, null);
  const json = JSON.stringify(summary);
  for (const canary of reserved) assert.ok(!json.includes(canary));
}

void test(
  'invited workerd accounts use a private test ledger without public signup or checkout',
  { timeout: 120000 },
  async () => {
    await using dir = await mkdtempDisposable(
      join(tmpdir(), 'gateway-invited-'),
    );
    const { edge, github } = await startWorker(dir.path, {
      invitees: [213],
      buyers: [],
    });
    try {
      await migrate(edge, 'gateway', 'DB');
      const access = await object(await consoleRequest(edge, 'device'));
      assert.ok(access.github && !access.open && !access.device);
      const owner = await account(edge, github, 213, true);
      const balance = await object(await owner.call('credits'));
      assert.equal(balance.availableMicros, 0);
      assert.equal(balance.heldMicros, 0);
      assert.deepEqual(balance.methods, []);
      await object(await owner.call('keys/revoke', { id: owner.keyId }));
      assert.equal((await owner.models()).status, 401);
      github.check();
    } finally {
      await edge.dispose();
    }
  },
);

function sharedAccounts(invited: boolean) {
  return async (t: TestContext) => {
    await using dir = await mkdtempDisposable(
      join(tmpdir(), 'gateway-worker-'),
    );
    const { edge, github, slot } = await startWorker(
      dir.path,
      invited ? { invitees: [213, 318] } : undefined,
    );
    try {
      for (const [name, binding] of [
        ['gateway', 'DB'],
        ['free-credits', 'Promos'],
        ['discovery-index', 'Listings'],
      ] as const)
        t.diagnostic(
          name + ' migrations: ' + (await migrate(edge, name, binding)),
        );
      assert.equal(
        (await object(await edge.dispatchFetch(api + 'health'))).ok,
        true,
      );
      assert.equal((await edge.dispatchFetch(api + 'models')).status, 401);
      assert.equal((await edge.dispatchFetch(consoleOrigin + '/')).status, 200);
      const access = await object(await consoleRequest(edge, 'device'));
      assert.ok(access.github && !access.device);
      assert.equal(access.open, invited ? undefined : true);
      if (invited) assert.ok(!(await githubSession(edge, github, 975)));
      const [a, b] = await Promise.all([
        account(edge, github, 213, false, invited ? '213' : undefined),
        account(edge, github, 318, false, invited ? '318' : undefined),
      ]);
      assert.ok(a.keyId !== b.keyId && a.secret !== b.secret);
      assert.equal((await a.call('keys/revoke', { id: b.keyId })).status, 404);
      let generations = 0;
      const scopes: string[] = [];
      const peer = await connect(
        edge,
        slot,
        async (command, _body, _signal, scope) => {
          if (command === 'models') {
            assert.equal(scope, undefined);
            return Response.json({
              models: [{ id: sampleChat.model, trial: false }],
            });
          }
          assert.equal(command, 'chat');
          assert.ok(scope && /^[a-f0-9]{64}$/.test(scope));
          scopes.push(scope);
          generations++;
          return Response.json({
            choices: [
              {
                message: { role: 'assistant', content: 'answer-fixture' },
                finish_reason: 'stop',
              },
            ],
            usage: {
              prompt_tokens: generations * 7,
              prompt_tokens_details: { cached_tokens: 2 },
              completion_tokens: generations * 3,
            },
          });
        },
      );
      try {
        const canaries = [
          slot.id,
          slot.secret,
          a.secret,
          b.secret,
          sampleChat.messages[0]!.content,
          'answer-fixture',
        ];
        await exercise(a, 1, [...canaries, b.keyId]);
        await exercise(b, 2, [...canaries, a.keyId]);
        for (const [user, format, expected] of [
          [a, 'messages', 3],
          [b, 'responses', 4],
        ] as const) {
          const result = await user.agent(
            format,
            sampleChat.model,
            'agent-canary',
          );
          assert.ok(result.headers.get('x-request-id'));
          const counts = agentCounts(format, await object(result));
          assert.deepEqual(counts, {
            input: expected * 7,
            output: expected * 3,
            cachedInputTokens: 2,
          });
          const summary = await object(await user.call('summary'));
          assert.ok(
            Array.isArray(summary.recent) && summary.recent.length === 2,
          );
          for (const row of summary.recent) {
            assert.equal(row.keyId, user.keyId);
            assert.equal(row.cachedInputTokens, 2);
          }
          for (const secret of [...canaries, 'agent-canary', ...scopes])
            assert.ok(!JSON.stringify(summary).includes(secret));
        }
        for (const user of [a, b]) {
          assert.equal(
            (await user.call('keys/revoke', { id: user.keyId })).status,
            200,
          );
          assert.equal((await user.models()).status, 401);
        }
        assert.equal(generations, 4);
        assert.equal(scopes.length, 4);
        assert.notEqual(scopes[0], scopes[1]);
        assert.equal(scopes[0], scopes[2]);
        assert.equal(scopes[1], scopes[3]);
        const db = await edge.getD1Database('DB');
        assert.equal(
          await db.prepare('SELECT count(*) AS n FROM user').first('n'),
          2,
        );
        assert.equal(
          await db
            .prepare('SELECT count(*) AS n FROM managed_calls')
            .first('n'),
          0,
        );
        github.check();
      } finally {
        peer.close();
      }
    } finally {
      await edge.dispose();
    }
  };
}

void test(
  'the bundled Gateway on workerd shares one Durable Object socket across two isolated GitHub accounts',
  { timeout: 180000 },
  sharedAccounts(false),
);

void test(
  'two invited GitHub accounts share free inference in workerd while public sign-in stays closed',
  { timeout: 180000 },
  sharedAccounts(true),
);
