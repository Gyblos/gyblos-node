import assert from 'node:assert/strict';
import { readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import test from 'node:test';

import { runCli } from '../apps/node/src/cli';
import { snapshot } from './support/doctor-fixture';
import { withHome, type Home } from './support/status-fixture';

const INDEX = 'https://discovery.gyblos.com/v1/registrations';

interface Sent {
  url: string;
  init: RequestInit;
}

const json = (status: number, body: unknown) => async () =>
  new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json' },
  });

async function register(
  home: Home,
  args: string[],
  options: {
    answer?: (input: string, init: RequestInit) => Promise<Response>;
    env?: Record<string, string>;
    prompt?: (question: string) => Promise<string>;
    registerIdentity?: () => Promise<boolean>;
  } = {},
) {
  const sent: Sent[] = [];
  let stdout = '';
  let stderr = '';
  const code = await runCli(['seller', 'register', ...args], {
    env: { GYBLOS_HOME: home.home, ...options.env },
    cwd: home.root,
    stdout: (text) => {
      stdout += text;
    },
    stderr: (text) => {
      stderr += text;
    },
    prompt: options.prompt,
    registerIdentity: options.registerIdentity,
    fetch: async (input, init) => {
      sent.push({ url: input, init });
      if (!options.answer) throw new Error('no network in this test');
      return options.answer(input, init);
    },
  });
  const output = stdout + stderr;
  assert.equal(output.includes(home.home), false, output);
  return { code, stdout, stderr, sent };
}

void test('seller register: a new registration sends only the NodeId and reports success', () =>
  withHome(async (home) => {
    const before = await snapshot(home.root);
    const result = await register(home, [], {
      answer: json(201, { ok: true, status: 'active' }),
    });
    assert.equal(result.code, 0, result.stderr);
    assert.equal(result.sent.length, 1);
    const [request] = result.sent;
    assert.equal(request!.url, INDEX);
    assert.equal(request!.init.method, 'POST');
    assert.deepEqual(JSON.parse(String(request!.init.body)), {
      nodeId: home.nodeId,
    });
    assert.match(
      result.stdout,
      new RegExp(
        `^Registering seller ${home.nodeId} with https://discovery\\.gyblos\\.com.*\nRegistered: this seller may now publish\.$`,
        'm',
      ),
    );
    assert.match(result.stdout, /Publishing is off in config\.toml/);
    assert.deepEqual(await snapshot(home.root), before);
  }));

void test('seller register: a repeat registration is already registered without asking anything', () =>
  withHome(async (home) => {
    const questions: string[] = [];
    const result = await register(home, [], {
      prompt: async (question) => {
        questions.push(question);
        return '';
      },
      answer: json(200, { ok: true, status: 'active' }),
    });
    assert.equal(result.code, 0, result.stderr);
    assert.deepEqual(questions, []);
    assert.match(
      result.stdout,
      /^Already registered: this seller may publish\./m,
    );
  }));

void test('seller register: each index refusal is a static code with a hint', () =>
  withHome(async (home) => {
    const cases: [number, unknown, RegExp][] = [
      [
        403,
        { error: 'IDENTITY_NOT_REGISTERED' },
        /^DISCOVERY_IDENTITY_NOT_REGISTERED: .*on chain/m,
      ],
      [
        403,
        { error: 'NODE_REVOKED' },
        /^DISCOVERY_NODE_REVOKED: .*contact Gyblos/m,
      ],
      [
        400,
        { error: 'INVALID_REGISTRATION' },
        /^DISCOVERY_REGISTRATION_REJECTED: /m,
      ],
      [403, { error: 'SOMETHING_NEW' }, /^DISCOVERY_REGISTRATION_REJECTED: /m],
      [
        429,
        { error: 'RATE_LIMITED' },
        /^DISCOVERY_RATE_LIMITED: .*wait a minute/m,
      ],
      [
        503,
        { error: 'DISCOVERY_UNAVAILABLE' },
        /^DISCOVERY_UNAVAILABLE: .*try again/m,
      ],
      [409, {}, /^DISCOVERY_HTTP_STATUS: .*try again/m],
      [500, {}, /^DISCOVERY_HTTP_STATUS: .*try again/m],
      [201, { ok: true }, /^DISCOVERY_MALFORMED_RESPONSE: .*try again/m],
      [404, {}, /^DISCOVERY_HTTP_STATUS: .*does not take registrations/m],
    ];
    for (const [status, body, expected] of cases) {
      const result = await register(home, [], { answer: json(status, body) });
      assert.equal(result.code, 1, `${status} ${JSON.stringify(body)}`);
      assert.match(result.stderr, expected);
      assert.match(result.stdout, /^Registering seller [0-9a-f]{64} with /);
      assert.doesNotMatch(result.stdout, /Registered/);
    }
    const offline = await register(home, [], {
      answer: async () => {
        throw new TypeError('fetch failed');
      },
    });
    assert.equal(offline.code, 1);
    assert.match(offline.stderr, /^DISCOVERY_NETWORK_FAILED: .*try again/m);
  }));

void test('seller register: a home without a seller role sends nothing', () =>
  withHome(
    async (home) => {
      const result = await register(home, []);
      assert.equal(result.code, 1);
      assert.match(result.stderr, /^SELLER_ROLE_MISSING: /m);
      assert.equal(result.sent.length, 0);
    },
    { role: false },
  ));

void test('seller register: an invalid config.toml is refused before any request', () =>
  withHome(async (home) => {
    const result = await register(home, [], {
      env: { GYBLOS_DISCOVERY_URL: 'not a url' },
    });
    assert.equal(result.code, 1);
    assert.match(result.stderr, /^REGISTER_CONFIG_INVALID: /m);
    assert.equal(result.sent.length, 0);
  }));

void test('seller register: any flag or extra arguments print usage', async () => {
  for (const args of [
    ['seller', 'register', '--force'],
    ['seller', 'register', 'extra'],
    ['seller', 'register', '--online'],
  ]) {
    let stderr = '';
    const code = await runCli(args, {
      env: {},
      stdout: () => {},
      stderr: (text) => {
        stderr += text;
      },
      fetch: async () => {
        throw new Error('no network in this test');
      },
    });
    assert.equal(code, 1, args.join(' '));
    assert.match(stderr, /^Usage: /, args.join(' '));
  }
});

void test('seller register retries the index only after the seller identity is ready', () =>
  withHome(async (home) => {
    let attempts = 0;
    let registrations = 0;
    const result = await register(home, [], {
      registerIdentity: async () => {
        registrations++;
        return true;
      },
      answer: async () => {
        attempts++;
        return attempts === 1
          ? new Response(JSON.stringify({ error: 'IDENTITY_NOT_REGISTERED' }), {
              status: 403,
              headers: { 'content-type': 'application/json' },
            })
          : new Response(JSON.stringify({ ok: true, status: 'active' }), {
              status: 201,
              headers: { 'content-type': 'application/json' },
            });
      },
    });
    assert.equal(result.code, 0, result.stderr);
    assert.equal(registrations, 1);
    assert.equal(attempts, 2);
  }));

void test('seller register gives a static useful hint when the registration simulation fails', () =>
  withHome(async (home) => {
    const { NodeError } = await import('@gyblos/node/errors');
    const { NODE_ERROR_CODES } = await import('@gyblos/node/constants');
    const result = await register(home, [], {
      registerIdentity: async () => {
        throw new NodeError(
          NODE_ERROR_CODES.SELLER_REGISTRATION_SIMULATION_FAILED,
        );
      },
      answer: json(403, { error: 'IDENTITY_NOT_REGISTERED' }),
    });
    assert.equal(result.code, 1);
    assert.match(result.stderr, /simulation.*SOL.*cost/i);
  }));

void test('seller register warns without blocking an older distinct payout', () =>
  withHome(async (home) => {
    const path = join(home.seller, 'role.json');
    const role = JSON.parse(await readFile(path, 'utf8'));
    const payout = '11111111111111111111111111111113';
    await writeFile(
      path,
      JSON.stringify({
        ...role,
        payTo: payout,
        authorizer: '11111111111111111111111111111114',
        facilitator: '11111111111111111111111111111115',
        buyer: '11111111111111111111111111111116',
      }),
    );
    const before = await snapshot(home.root);
    const result = await register(home, [], {
      answer: json(201, { ok: true, status: 'active' }),
    });
    assert.equal(result.code, 0, result.stderr);
    assert.match(result.stderr, /payout.*different.*owner/i);
    assert.equal(result.stderr.includes(payout), false);
    assert.deepEqual(await snapshot(home.root), before);
    await writeFile(
      path,
      JSON.stringify({
        ...role,
        payTo: role.owner,
        authorizer: '11111111111111111111111111111114',
        facilitator: '11111111111111111111111111111115',
        buyer: '11111111111111111111111111111116',
      }),
    );
    const unified = await register(home, [], {
      answer: json(201, { ok: true, status: 'active' }),
    });
    assert.equal(unified.code, 0, unified.stderr);
    assert.doesNotMatch(unified.stderr, /payout.*different.*owner/i);
  }));

void test('seller register shows missing SOL only for the explicit funds-required error code', () =>
  withHome(async (home) => {
    const { NodeError } = await import('@gyblos/node/errors');
    const { NODE_ERROR_CODES } = await import('@gyblos/node/constants');
    for (const code of [
      NODE_ERROR_CODES.SELLER_REGISTRATION_STATE_UNAVAILABLE,
      NODE_ERROR_CODES.SELLER_REGISTRATION_SIMULATION_FAILED,
    ]) {
      const result = await register(home, [], {
        answer: json(403, { error: 'IDENTITY_NOT_REGISTERED' }),
        registerIdentity: async () => {
          throw new NodeError(code, {
            missingLamports: 1000000n,
            requiredLamports: 2000000n,
          });
        },
      });
      assert.equal(result.code, 1);
      assert.doesNotMatch(result.stderr, /you need .*more SOL/);
    }
    const missing = await register(home, [], {
      answer: json(403, { error: 'IDENTITY_NOT_REGISTERED' }),
      registerIdentity: async () => {
        throw new NodeError(
          NODE_ERROR_CODES.SELLER_REGISTRATION_FUNDS_REQUIRED,
          { missingLamports: 1000000n, requiredLamports: 2000000n },
        );
      },
    });
    assert.equal(missing.code, 1);
    assert.match(missing.stderr, /you need 0\.001000000 more SOL/);
  }));
