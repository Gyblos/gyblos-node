import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { test, type TestContext } from 'node:test';

import { record } from '@gyblos/gateway/contract';
import { StreamMeter, usage } from '@gyblos/gateway/usage';

import { batchDeferred } from './support/batch-deferred';
import type { SqliteD1 } from './support/d1-sqlite';
import { asMap, sampleChat } from './support/gateway';
import { withCard } from './support/gateway-credits';
import {
  chatPath,
  managedGateway,
  paidInput,
  paidReply,
  summaryPath,
} from './support/gateway-managed';

function gatewayRows({ raw }: SqliteD1, id: string) {
  const rows = JSON.stringify([
    raw.prepare('SELECT * FROM requests').all(),
    raw.prepare('SELECT * FROM managed_calls').all(),
    raw.prepare('SELECT * FROM credit_ledger').all(),
    raw.prepare('SELECT * FROM connections').all(),
    raw.prepare('SELECT * FROM apikey').all(),
    raw.prepare('SELECT * FROM key_policy').all(),
  ]);
  assert.ok(rows.includes(id));
  return rows;
}
const external = 'openai/local-fixture';
const canary = 'isolated-gateway-canary';
const marker = 'external-operation-' + canary;
async function connected(t: TestContext, barrier?: Promise<void>) {
  let calls = 0;
  let fail = false;
  let cached: number | undefined;
  const f = await withCard(t, {}, async (req) => {
    calls++;
    if (calls === 1) await barrier;
    assert.ok(req.headers.get('authorization')?.includes(canary));
    assert.ok(!req.headers.has('Idempotency-Key'));
    if (fail) throw Error('provider-error-' + canary);
    return Response.json({
      choices: [
        { message: { role: 'assistant', content: 'response-' + canary } },
      ],
      usage: {
        prompt_tokens: 9,
        completion_tokens: 3,
        prompt_tokens_details: { cached_tokens: cached },
      },
    });
  });
  await f.fund(100);
  const guest = await f.session('guest');
  const issue = async (cookie: string, limit = 10) => {
    const connection = await f.request(
      '/api/console/connections',
      {
        provider: 'openai',
        model: 'local-fixture',
        secret: 'provider-' + canary + '-' + randomUUID(),
      },
      cookie,
    );
    assert.equal(connection.status, 200);
    const key = await asMap(
      await f.request(
        '/api/console/keys',
        { name: 'By provider', external: true, limit },
        cookie,
      ),
    );
    assert.ok(typeof key.secret === 'string' && typeof key.id === 'string');
    return { secret: key.secret, id: key.id };
  };
  const key = await issue(f.cookie);
  const other = await issue(guest);
  function ask(
    secret: string,
    token: string | null = marker,
    model = external,
  ) {
    return f.app.request(
      f.env.API_ORIGIN + chatPath,
      {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          Authorization: 'Bearer ' + secret,
          ...(token !== null && { 'Idempotency-Key': token }),
        },
        body: JSON.stringify({
          model,
          messages: [
            { role: 'user', content: 'prompt-' + canary },
            {
              role: 'tool',
              tool_call_id: 'tool-1',
              content: 'payload-' + canary,
            },
          ],
          tools: [
            {
              type: 'function',
              function: { name: 'fixture', description: 'tool-' + canary },
            },
          ],
        }),
      },
      f.env,
    );
  }
  const summary = async (cookie: string) =>
    asMap(await f.request(summaryPath, undefined, cookie));
  return {
    f,
    guest,
    issue,
    key,
    other,
    ask,
    summary,
    calls: () => calls,
    report: (count: number) => {
      cached = count;
    },
    fail: () => {
      fail = true;
    },
  };
}

void test('G03 two concurrent BYOK requests with the same operation reach the provider once and stay isolated from free calls', async (t) => {
  const pause = batchDeferred<void>();
  t.after(() => pause.resolve());
  const { f, guest, key, other, ask, summary, calls } = await connected(
    t,
    pause.promise,
  );
  const pending = [ask(key.secret), ask(key.secret)];
  const conflict = await Promise.race(pending);
  pause.resolve();
  const responses = await Promise.all(pending);
  assert.equal(conflict.status, 409);
  assert.equal(conflict.headers.get('x-should-retry'), 'false');
  assert.deepEqual((await asMap(conflict)).error, {
    message: 'duplicate_request',
    type: 'gateway_error',
    code: 'duplicate_request',
  });
  assert.deepEqual(responses.map((r) => r.status).sort(), [200, 409]);
  assert.equal(calls(), 1);
  assert.ok(responses[0]!.headers.get('x-request-id'));
  assert.equal(
    responses[0]!.headers.get('x-request-id'),
    responses[1]!.headers.get('x-request-id'),
  );
  const neighbor = await ask(other.secret);
  assert.equal(neighbor.status, 200);
  assert.notEqual(
    neighbor.headers.get('x-request-id'),
    conflict.headers.get('x-request-id'),
  );
  assert.equal(calls(), 2);
  const { limit } = await summary(guest);
  assert.ok(typeof limit === 'number');
  const second = await asMap(
    await f.request(
      '/api/console/keys',
      { name: 'History', external: false, limit },
      guest,
    ),
  );
  assert.ok(typeof second.id === 'string');
  const copy = f.db.raw.prepare(
    'INSERT INTO requests (id,owner,key_id,provider,model,status,started) SELECT ?,owner,?,provider,model,status,started FROM requests WHERE key_id=? LIMIT 1',
  );
  for (let i = 1; i < limit; i++) copy.run(randomUUID(), second.id, other.id);
  const duplicate = await ask(other.secret);
  assert.equal(duplicate.status, 409);
  assert.equal(
    duplicate.headers.get('x-request-id'),
    neighbor.headers.get('x-request-id'),
  );
  assert.equal((await ask(other.secret, 'distinct')).status, 429);
  assert.equal(
    (await f.request(chatPath, sampleChat, '', other.secret)).status,
    429,
  );
  assert.equal(
    (await f.request(chatPath, sampleChat, '', key.secret)).status,
    200,
  );
  assert.equal((await ask(key.secret, 'distinct')).status, 200);
  assert.equal(calls(), 3);
  assert.equal((await f.balance()).availableMicros, 1000000);
  assert.equal((await f.balance(guest)).availableMicros, 0);
  assert.equal((await f.balance()).heldMicros, 0);
  assert.equal(f.calls.filter((cmd) => cmd === 'chat').length, 1);
  assert.equal(f.db.raw.prepare('SELECT * FROM managed_calls').all().length, 0);
});

void test('G03 BYOK retries are scoped to a valid key and owner across provider changes and consume one slot', async (t) => {
  const { f, key, issue, ask, calls } = await connected(t);
  const first = await ask(key.secret);
  const id = first.headers.get('x-request-id');
  assert.equal(first.status, 200);
  assert.ok(id);
  const changed = await f.request(
    '/api/console/connections',
    {
      provider: 'openrouter',
      model: 'changed',
      secret: 'new-' + canary + '-' + randomUUID(),
    },
    f.cookie,
  );
  assert.equal(changed.status, 200);
  const retry = await ask(key.secret, marker, 'openrouter/changed');
  assert.equal(retry.status, 409);
  assert.equal(retry.headers.get('x-request-id'), id);
  assert.equal(calls(), 1);
  const second = await issue(f.cookie, 1);
  const independent = await ask(second.secret);
  assert.equal(independent.status, 200);
  const secondId = independent.headers.get('x-request-id');
  assert.ok(secondId && secondId !== id);
  const replay = await ask(second.secret);
  assert.equal(replay.status, 409);
  assert.equal(replay.headers.get('x-request-id'), secondId);
  assert.equal((await ask(second.secret, 'other')).status, 429);
  const revoked = await f.request(
    '/api/console/keys/revoke',
    { id: second.id },
    f.cookie,
  );
  assert.equal(revoked.status, 200);
  const afterRevocation = await ask(second.secret);
  assert.equal(afterRevocation.status, 401);
  assert.notEqual(afterRevocation.headers.get('x-request-id'), secondId);
  const distinct = [await ask(key.secret, null), await ask(key.secret, null)];
  assert.ok(distinct.every((response) => response.ok));
  assert.notEqual(
    distinct[0]?.headers.get('x-request-id'),
    distinct[1]?.headers.get('x-request-id'),
  );
  assert.equal(calls(), 4);
  assert.equal(
    f.db.raw.prepare('SELECT COUNT(*) AS total FROM requests').get()?.total,
    4,
  );
});

void test('G04 tool and provider canaries stay out of workspace activity and a missing cache counter stays unknown', async (t) => {
  const { f, guest, key, other, ask, summary, fail } = await connected(t);
  const diagnostics: string[] = [];
  t.mock.method(process.stderr, 'write', (value: unknown) => {
    if (typeof value === 'string') diagnostics.push(value);
    return true;
  });
  const success = await ask(key.secret);
  assert.equal(success.status, 200);
  const id = success.headers.get('x-request-id');
  assert.ok(id);
  fail();
  const rejected = await ask(other.secret, 'fail-' + marker);
  assert.equal(rejected.status, 502);
  const duplicate = await ask(other.secret, 'fail-' + marker);
  assert.equal(duplicate.status, 409);
  assert.equal(
    duplicate.headers.get('x-request-id'),
    rejected.headers.get('x-request-id'),
  );
  const error = await rejected.text();
  const owner = await summary(f.cookie);
  const neighbor = await summary(guest);
  const activity = JSON.stringify([
    owner,
    neighbor,
    error,
    await duplicate.text(),
    diagnostics,
    gatewayRows(f.db, id),
  ]);
  assert.ok(!activity.includes(canary));
  assert.ok(!activity.includes(key.secret));
  assert.ok(!activity.includes(other.secret));
  assert.ok(!JSON.stringify(neighbor).includes(id));
  assert.ok(!JSON.stringify(neighbor).includes(key.id));
  assert.ok(Array.isArray(owner.recent) && owner.recent.length === 1);
  const event: unknown = owner.recent[0];
  assert.ok(record(event));
  assert.equal(event.input, 9);
  assert.equal(event.output, 3);
  assert.equal(event.cachedInputTokens, null);
  assert.equal('byokOperation' in event, false);
  assert.equal('byok_operation' in event, false);
});

void test('G04 cache parsing distinguishes missing observations from zero and validates streaming counts', () => {
  const counts = (cached_tokens: unknown) => ({
    usage: {
      prompt_tokens: 9,
      completion_tokens: 3,
      prompt_tokens_details: { cached_tokens },
    },
  });
  const meter = new StreamMeter();
  meter.add('data: ' + JSON.stringify(counts(4)) + '\n\n');
  assert.deepEqual(meter.tokens, { input: 9, output: 3, cachedInputTokens: 4 });
  assert.deepEqual(usage(counts(0)), {
    input: 9,
    output: 3,
    cachedInputTokens: 0,
  });
  for (const invalid of [-1, 9.5, 10, null, '2'])
    assert.deepEqual(usage(counts(invalid)), { input: 9, output: 3 });
});

void test('G04 BYOK persists zero and positive cache observations and ignores invalid token counts', async (t) => {
  const { f, key, ask, report, summary, calls } = await connected(t);
  for (const invalid of ['', 'invalid token', 'a'.repeat(129)]) {
    assert.equal((await ask(key.secret, invalid)).status, 400);
  }
  for (const observed of [0, 4, 12]) {
    report(observed);
    const result = await ask(key.secret, 'request-' + observed);
    assert.equal(result.status, 200);
    const { recent } = await summary(f.cookie);
    assert.ok(Array.isArray(recent));
    const row = recent
      .filter(record)
      .find((item) => item.id === result.headers.get('x-request-id'));
    assert.equal(row?.cachedInputTokens, observed > 9 ? null : observed);
  }
  assert.equal(calls(), 3);
});

void test('G04 a shared buyer keeps managed prompts, tool calls and errors out of diagnostics, the ledger and the other account', async (t) => {
  const logs: string[] = [];
  t.mock.method(process.stderr, 'write', (value: unknown) => {
    if (typeof value === 'string') logs.push(value);
    return true;
  });
  let calls = 0;
  const f = await managedGateway(t, async (_account, _cmd, data) => {
    assert.ok(JSON.stringify(data).includes('tool-' + canary));
    calls++;
    if (calls > 1) throw Error('upstream-' + canary);
    return Response.json(paidReply());
  });
  await f.fund(100);
  const guest = await f.session('guest');
  const key = await f.spend();
  const input = {
    ...paidInput,
    messages: [
      { role: 'user', content: 'prompt-' + canary },
      { role: 'tool', tool_call_id: 'fixture', content: 'tool-' + canary },
    ],
    tools: [
      {
        type: 'function',
        function: { name: 'fixture', description: 'schema-' + canary },
      },
    ],
  };
  const success = await f.post(key, input, { 'Idempotency-Key': marker });
  assert.equal(success.status, 200);
  const id = success.headers.get('x-request-id');
  assert.ok(id);
  assert.ok((await success.text()).includes('response-canary'));
  const error = await f.post(key, input, { 'Idempotency-Key': marker + '-2' });
  assert.equal(error.status, 502);
  assert.equal(calls, 2);
  const own = await f.summary();
  const neighbor = await asMap(await f.request(summaryPath, undefined, guest));
  assert.ok(Array.isArray(own.recent));
  assert.deepEqual(
    own.recent.filter(record).map((event) => event.cachedInputTokens),
    [null, null],
  );
  assert.deepEqual(neighbor.recent, []);
  assert.ok(!JSON.stringify(neighbor).includes(id));
  const evidence = JSON.stringify([
    logs,
    own,
    neighbor,
    await error.text(),
    gatewayRows(f.db, id),
  ]);
  for (const value of [key, f.seller.secret, canary, 'response-canary'])
    assert.ok(!evidence.includes(value));
});
