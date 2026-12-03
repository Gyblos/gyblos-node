import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';

import { run } from '@gyblos/node-app/buyer-keys-cli';
import { BUYER_API_KEYS } from '@gyblos/protocol/buyer-api-keys';

const token = 'a'.repeat(43);
const scope = {
  network: 'synthetic-network',
  mint: '1'.repeat(32),
  payer: '2'.repeat(32),
};
const policy = {
  version: 1,
  policyId: '11111111-1111-4111-8111-111111111111',
  model: 'synthetic-model',
  maxTokens: 128,
  maxAtomic: '1000000',
  ...scope,
};
const keyId = '22222222-2222-4222-8222-222222222222';
const secret = 'gyb_' + 'b'.repeat(43);
const snapshot = (revoked = false) => ({
  version: BUYER_API_KEYS.VERSION,
  scope,
  keys: [
    {
      id: keyId,
      name: 'Coding tools',
      limitAtomic: '1250000',
      spentAtomic: '0',
      settledAtomic: '0',
      approvedAtomic: '0',
      reservedAtomic: '0',
      revoked,
    },
  ],
  blocked: false,
});
function capture() {
  const lines: string[] = [];
  return {
    lines,
    stream: {
      write(text: string) {
        lines.push(text);
        return true;
      },
    },
  };
}
async function home(t: test.TestContext) {
  const directory = await mkdtemp(join(tmpdir(), 'gyblos-keys-cli-'));
  t.after(() => rm(directory, { recursive: true, force: true }));
  await mkdir(join(directory, 'buyer'), { recursive: true, mode: 0o700 });
  await writeFile(join(directory, 'buyer', 'api-token'), token, {
    mode: 0o600,
  });
  return { GYBLOS_HOME: directory };
}
function server(
  replies: unknown[],
  calls: { url: string; init?: RequestInit }[],
): typeof fetch {
  return async (input, init) => {
    calls.push({ url: String(input), init });
    const reply = replies[calls.length - 1];
    assert.ok(reply);
    return Response.json(reply);
  };
}
void test('keys create list and revoke use the owner API once and print one JSON document', async (t) => {
  const environment = await home(t);
  const calls: { url: string; init?: RequestInit }[] = [];
  const fetcher = server(
    [policy, { snapshot: snapshot(), created: { id: keyId, secret } }],
    calls,
  );
  const out = capture();
  const err = capture();
  const code = await run(['create', 'Coding tools', '1.25', '--json'], {
    environment,
    fetch: fetcher,
    out: out.stream,
    err: err.stream,
  });
  assert.equal(code, 0);
  assert.deepEqual(err.lines, []);
  const created = JSON.parse(out.lines.join(''));
  assert.equal(created.ok, true);
  assert.equal(created.created.secret, secret);
  assert.equal(calls.length, 2);
  assert.equal(calls[0]!.url, 'http://127.0.0.1:4031/v1/gyblos/status');
  assert.equal(calls[1]!.url, 'http://127.0.0.1:4031/v1/gyblos/api-keys');
  assert.equal(calls[0]!.init?.redirect, 'error');
  assert.equal(calls[1]!.init?.redirect, 'error');
  const headers = new Headers(calls[1]!.init?.headers);
  assert.equal(headers.get('authorization'), 'Bearer ' + token);
  assert.equal(headers.get('if-match'), '"' + policy.policyId + '"');
  assert.deepEqual(JSON.parse(String(calls[1]!.init?.body)), {
    action: 'create',
    name: 'Coding tools',
    limitAtomic: '1250000',
  });

  calls.length = 0;
  out.lines.length = 0;
  const freeKey = server(
    [policy, { snapshot: snapshot(), created: { id: keyId, secret } }],
    calls,
  );
  assert.equal(
    await run(['create', 'Free tools', '0', '--json'], {
      environment,
      fetch: freeKey,
      out: out.stream,
      err: err.stream,
    }),
    0,
  );
  assert.deepEqual(JSON.parse(String(calls[1]!.init?.body)), {
    action: 'create',
    name: 'Free tools',
    limitAtomic: '0',
  });

  calls.length = 0;
  out.lines.length = 0;
  const listed = server([{ snapshot: snapshot() }], calls);
  assert.equal(
    await run(['list', '--json'], {
      environment,
      fetch: listed,
      out: out.stream,
      err: err.stream,
    }),
    0,
  );
  assert.equal(calls.length, 1);
  assert.equal(calls[0]!.url, 'http://127.0.0.1:4031/v1/gyblos/api-keys');
  assert.equal(JSON.parse(out.lines.join('')).snapshot.keys.length, 1);

  calls.length = 0;
  out.lines.length = 0;
  const revoked = server([policy, { snapshot: snapshot(true) }], calls);
  assert.equal(
    await run(['revoke', keyId, '--json'], {
      environment,
      fetch: revoked,
      out: out.stream,
      err: err.stream,
    }),
    0,
  );
  assert.equal(calls.length, 2);
  assert.deepEqual(JSON.parse(String(calls[1]!.init?.body)), {
    action: 'revoke',
    id: keyId,
  });
  assert.equal(JSON.parse(out.lines.join('')).snapshot.keys[0].revoked, true);
});

void test('keys replies stop at the protocol response bound', async (t) => {
  const environment = await home(t);
  const out = capture();
  const err = capture();
  const padded = JSON.stringify({ snapshot: snapshot() }).padEnd(
    BUYER_API_KEYS.MAX_RESPONSE_BYTES + 1,
    ' ',
  );
  const fetcher: typeof fetch = async () =>
    new Response(padded, {
      status: 200,
      headers: { 'content-type': 'application/json' },
    });
  assert.equal(
    await run(['list', '--json'], {
      environment,
      fetch: fetcher,
      out: out.stream,
      err: err.stream,
    }),
    1,
  );
  assert.deepEqual(JSON.parse(out.lines.join('')), {
    ok: false,
    code: 'BUYER_KEYS_REPLY_INVALID',
  });
});

void test('an operator token rejection is machine-readable authentication failure', async (t) => {
  const environment = await home(t);
  const out = capture();
  const err = capture();
  const fetcher: typeof fetch = async () =>
    Response.json(
      {
        error: {
          message: 'PAID_BUYER_UNAUTHORIZED',
          type: 'authentication_error',
          param: null,
          code: 'PAID_BUYER_UNAUTHORIZED',
        },
      },
      { status: 401 },
    );
  assert.equal(
    await run(['list', '--json'], {
      environment,
      fetch: fetcher,
      out: out.stream,
      err: err.stream,
    }),
    1,
  );
  assert.deepEqual(JSON.parse(out.lines.join('')), {
    ok: false,
    code: 'BUYER_KEYS_OPERATOR_UNAUTHORIZED',
  });
});

void test('keys usage failures and unavailable operator credentials are machine-readable', async (t) => {
  const environment = await home(t);
  const out = capture();
  const err = capture();
  let calls = 0;
  const fetcher: typeof fetch = async () => {
    calls++;
    return Response.json({});
  };
  assert.equal(
    await run(['create', 'only-a-name', '--json'], {
      environment,
      fetch: fetcher,
      out: out.stream,
      err: err.stream,
    }),
    1,
  );
  assert.equal(calls, 0);
  assert.deepEqual(JSON.parse(out.lines.join('')), {
    ok: false,
    code: 'BUYER_KEY_INVALID',
  });

  const empty = await mkdtemp(join(tmpdir(), 'gyblos-keys-cli-empty-'));
  t.after(() => rm(empty, { recursive: true, force: true }));
  out.lines.length = 0;
  assert.equal(
    await run(['list', '--json'], {
      environment: { GYBLOS_HOME: empty },
      fetch: fetcher,
      out: out.stream,
      err: err.stream,
    }),
    1,
  );
  assert.deepEqual(JSON.parse(out.lines.join('')), {
    ok: false,
    code: 'BUYER_KEYS_OPERATOR_TOKEN_UNAVAILABLE',
  });
});

void test('the buyer executable reports a missing operator token as one JSON failure', async (t) => {
  const directory = await mkdtemp(join(tmpdir(), 'gyblos-keys-executable-'));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const executable = new URL('../apps/node/src/bin.ts', import.meta.url)
    .pathname;
  const result = spawnSync(
    process.execPath,
    [
      '--import',
      import.meta.resolve('tsx'),
      executable,
      'buyer',
      'keys',
      'list',
      '--json',
    ],
    {
      env: { ...process.env, GYBLOS_HOME: directory },
      encoding: 'utf8',
    },
  );
  assert.equal(result.status, 1);
  assert.equal(result.stderr, '');
  assert.equal(
    result.stdout,
    '{"ok":false,"code":"BUYER_KEYS_OPERATOR_TOKEN_UNAVAILABLE"}\n',
  );
});
