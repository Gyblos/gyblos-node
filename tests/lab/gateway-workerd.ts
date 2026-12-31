import assert from 'node:assert/strict';
import { mkdtempDisposable } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test, type TestContext } from 'node:test';

import { record } from '@gyblos/gateway/contract';
import { devices } from '@gyblos/gateway/host';

import { batchDeferred } from '../support/batch-deferred';
import { sampleChat } from '../support/gateway';
import { freshSecret } from '../support/gateway-open';
import {
  account,
  agentCounts,
  connect,
  consoleRequest,
  githubSession,
  keyedAccount,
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
  dedicated = false,
) {
  const catalog = await object(await owner.models());
  assert.equal(catalog.shared, dedicated ? undefined : true);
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
  const response = await owner.ask(sampleChat);
  const requestId = response.headers.get('x-request-id');
  assert.ok(requestId);
  const result = await object(response);
  assert.ok(Array.isArray(result.choices) && result.choices.length === 1);
  const summary = await object(await owner.call('summary'));
  const recent: unknown = summary.recent;
  assert.ok(Array.isArray(recent) && recent.length === 1);
  const row: unknown = recent[0];
  assert.ok(record(row) && row.keyId === owner.keyId);
  assert.equal(row.id, requestId);
  assert.equal(row.status, 'ok');
  if (dedicated) assert.equal(row.funding, null);
  assert.equal(row.input, n * 7);
  assert.equal(row.output, n * 3);
  assert.equal(row.heldMicros, 0);
  assert.equal(row.costMicros, null);
  const json = JSON.stringify(summary);
  for (const canary of reserved) assert.ok(!json.includes(canary));
  return summary;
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

void test(
  'a dedicated device buyer in invited mode serves free inference without web credentials or a shared pool',
  { timeout: 120000 },
  async () => {
    await using resources = new AsyncDisposableStack();
    const dir = resources.use(
      await mkdtempDisposable(join(tmpdir(), 'gateway-device-')),
    );
    const device = { id: '213', login: 'pilot', secret: freshSecret() };
    const { edge, github } = await startWorker(dir.path, { device });
    resources.defer(() => edge.dispose());
    await migrate(edge, 'gateway', 'DB');
    assert.deepEqual(await object(await consoleRequest(edge, 'device')), {
      multiple: false,
    });
    assert.equal(
      (await consoleRequest(edge, 'github', '', '', {})).status,
      403,
    );
    const approval = batchDeferred<void>();
    resources.defer(() => approval.resolve());
    const login = devices(
      device.id,
      async (ui) => {
        ui.display('https://github.com/login/device', 'TEST-CODE');
        await approval.promise;
        return (await ui.confirm(device.id)) ? device.id : '';
      },
      Date.now,
    );
    const peer = await connect(edge, device, async (command, body) => {
      if (command === 'start') return login.start(body);
      if (command === 'poll') return login.poll(body);
      if (command === 'models')
        return Response.json({
          models: [{ id: sampleChat.model, trial: false }],
        });
      assert.equal(command, 'chat');
      return Response.json({
        choices: [{ message: { role: 'assistant', content: 'device-answer' } }],
        usage: { prompt_tokens: 7, completion_tokens: 3 },
      });
    });
    resources.defer(() => peer.close());
    const start = async () => {
      const initial = await consoleRequest(edge, 'device', '', '', {});
      assert.equal((await object(initial)).userCode, 'TEST-CODE');
      const cookie = initial.headers.get('set-cookie')?.split(';')[0];
      assert.ok(cookie);
      return cookie;
    };
    const poll = (cookie: string, cancel = false) =>
      edge.dispatchFetch(consoleOrigin + '/api/auth/device', {
        method: 'POST',
        headers: {
          origin: consoleOrigin,
          cookie,
          'x-gyblos-console': '1',
          'content-type': 'application/json',
        },
        body: JSON.stringify({ cancel }),
      });
    const pending = await start();
    assert.equal((await poll(pending)).status, 202);
    const cancelled = await poll(pending, true);
    assert.equal((await object(cancelled)).ok, true);
    assert.match(
      cancelled.headers.get('set-cookie') ?? '',
      /gyblos_device=.*Max-Age=0/,
    );
    assert.ok(
      !cancelled.headers
        .getSetCookie()
        .some((line) => line.includes('session_token=')),
    );
    assert.equal((await poll(pending)).status, 401);
    const next = await start();
    assert.ok(next !== pending);
    approval.resolve();
    const accepted = await poll(next);
    assert.equal((await object(accepted)).ok, true);
    const session = accepted.headers
      .getSetCookie()
      .find((line) => line.includes('session_token='))
      ?.split(';')[0];
    assert.ok(session);
    const user = await keyedAccount(edge, session, device.id, false, 1);
    const summary = await exercise(
      user,
      1,
      [device.secret, user.secret, 'device-answer'],
      true,
    );
    assert.equal(summary.workspace, device.id);
    const performance = summary.performance;
    assert.ok(record(performance) && Array.isArray(performance.groups));
    const network: unknown[] = performance.groups.filter(
      (group: unknown) =>
        record(group) &&
        typeof group.label === 'string' &&
        group.label.startsWith('Network · '),
    );
    assert.equal(network.length, 1);
    const segment = network[0];
    assert.ok(record(segment) && record(segment.metrics));
    assert.equal(segment.label, 'Network · unknown');
    assert.equal(segment.metrics.total, 1);
    assert.equal(summary.creditsEnabled, false);
    assert.ok(Array.isArray(summary.keys) && summary.keys.length === 1);
    const policy: unknown = summary.keys[0];
    assert.ok(record(policy) && policy.id === user.keyId);
    assert.equal(policy.daily, 1);
    assert.equal(policy.external, 0);
    assert.equal(policy.managed, 0);
    await object(await user.call('keys/revoke', { id: user.keyId }));
    assert.equal((await user.models()).status, 401);
    const db = await edge.getD1Database('DB');
    assert.equal(
      await db.prepare('SELECT count(*) AS n FROM managed_calls').first('n'),
      0,
    );
    github.check();
  },
);
