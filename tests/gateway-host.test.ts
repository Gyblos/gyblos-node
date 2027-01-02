import assert from 'node:assert/strict';
import { lstat, mkdtemp } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';

import { loadBuyerSelectionConfig } from '@gyblos/buyer/buyer-config-file';
import { WELCOME_NODES } from '@gyblos/config/desktop-login';
import { ROLE_KEY_FILES, rolePathIn } from '@gyblos/config/home';
import { SOLANA_NETWORKS } from '@gyblos/config/network';
import {
  buyerIdentity,
  devices,
  freePolicy,
  offersFrom,
} from '@gyblos/gateway/host';
import { REASONING_LEVELS } from '@gyblos/protocol/constants';

import { asMap } from './support/gateway';

void test('device challenges are random, expire and can only redeem once for the invited account', async () => {
  let now = 0;
  let resolve!: (value: string) => void;
  const pending = new Promise<string>((finish) => {
    resolve = finish;
  });
  const login = devices(
    '7',
    async (ui) => {
      ui.display('https://github.com/login/device', 'XXXX-YYYY');
      assert.equal(await ui.confirm('777'), false);
      return pending;
    },
    () => now,
  );
  const challenge = crypto.randomUUID();
  assert.equal((await login.start({ challenge: 'small' })).status, 400);
  assert.equal((await login.start({ challenge })).status, 200);
  assert.equal(login.poll({ challenge: crypto.randomUUID() }).status, 401);
  assert.equal(login.poll({ challenge }).status, 202);
  resolve('7');
  await new Promise<void>((resolve) => setImmediate(resolve));
  assert.deepEqual(await asMap(login.poll({ challenge })), { accountId: '7' });
  assert.equal(login.poll({ challenge }).status, 401);
  const next = crypto.randomUUID();
  await login.start({ challenge: next });
  now = 910000;
  assert.equal(login.poll({ challenge: next }).status, 401);
});
void test('cancelling a challenge releases its slot and approval cannot outlive the issuer deadline', async () => {
  let now = 0;
  const login = devices(
    '7',
    async (ui, limit) => {
      limit(180);
      ui.display('https://github.com/login/device', 'XXXX-YYYY');
      return new Promise<string>(() => {});
    },
    () => now,
  );
  for (let i = 0; i < 3; i++) {
    const challenge = crypto.randomUUID();
    assert.equal(
      (await asMap(await login.start({ challenge }))).expiresIn,
      180,
    );
    assert.equal(login.poll({ challenge, cancel: true }).status, 200);
    assert.equal(login.poll({ challenge }).status, 401);
  }
  const challenge = crypto.randomUUID();
  assert.equal((await login.start({ challenge })).status, 200);
  now = 181000;
  assert.equal(login.poll({ challenge }).status, 401);
});
void test('an invited owner can return from a suspended browser tab before the advertised GitHub deadline', async () => {
  let now = 0;
  let approve!: (id: string) => void;
  const wait = new Promise<string>((resolve) => {
    approve = resolve;
  });
  const login = devices(
    '7',
    async (ui) => {
      ui.display('https://github.com/login/device', 'XXXX-YYYY');
      return wait;
    },
    () => now,
  );
  const challenge = crypto.randomUUID();
  const start = await asMap(await login.start({ challenge }));
  assert.equal(start.expiresIn, 900);
  now = 180000;
  assert.equal(login.poll({ challenge }).status, 202);
  approve('7');
  await new Promise<void>((finish) => setImmediate(finish));
  now = 265000;
  assert.equal(login.poll({ challenge }).status, 200);
  assert.equal(login.poll({ challenge }).status, 401);
});
void test('failed device starts free their slots immediately while the attempt rate limit remains in force', async () => {
  let attempts = 0;
  let now = 0;
  const login = devices(
    '7',
    async (ui) => {
      attempts++;
      if (attempts < 4) throw Error('issuer_unavailable');
      ui.display('https://github.com/login/device', 'XXXX-YYYY');
      return '7';
    },
    () => now,
  );
  for (let i = 0; i < 3; i++)
    assert.equal(
      (await login.start({ challenge: crypto.randomUUID() })).status,
      503,
    );
  const challenge = crypto.randomUUID();
  assert.equal((await login.start({ challenge })).status, 200);
  assert.equal(
    (await login.start({ challenge: crypto.randomUUID() })).status,
    429,
  );
  assert.equal(attempts, 4);
  await new Promise<void>((resolve) => setImmediate(resolve));
  assert.equal(login.poll({ challenge }).status, 200);
  now = 61000;
  assert.equal(
    (await login.start({ challenge: crypto.randomUUID() })).status,
    200,
  );
});
void test('a different GitHub account cannot authorize access or redeem its code', async () => {
  const login = devices(
    '7',
    async (ui) => {
      ui.display('https://github.com/login/device', 'XXXX-YYYY');
      return '8';
    },
    Date.now,
  );
  const challenge = crypto.randomUUID();
  await login.start({ challenge });
  await new Promise<void>((resolve) => setImmediate(resolve));
  assert.equal(login.poll({ challenge }).status, 401);
});
void test('only free zero-priced offers or exact Gyblos grant sellers appear, without silently spending a grant', () => {
  const trial = WELCOME_NODES[0];
  const sample = {
    id: 'demo',
    node: 'a'.repeat(64),
    quantization: null,
    variant: null,
  };
  const listing = (
    nodeId: string,
    modelId: string,
    price: string,
    acceptsGyblosCredits = false,
  ) => ({
    nodeId,
    policy: {
      maxConcurrentRequests: 1,
      offers: [{ maxConcurrentRequests: 1, acceptsGyblosCredits }],
    },
    models: [
      {
        modelId,
        variant: null,
        quantization: null,
        reasoning: [REASONING_LEVELS.OFF],
        pricing: { inputAtomicPerMtok: price, outputAtomicPerMtok: price },
      },
    ],
  });
  assert.deepEqual(
    offersFrom([], [listing(trial.node, trial.id, '9')], true),
    [],
  );
  assert.deepEqual(
    offersFrom([], [listing(trial.node, trial.id, '0')], true),
    [],
  );
  const rows = [
    listing(trial.node, trial.id, '9', true),
    listing(sample.node, sample.id, '0'),
    listing('c'.repeat(64), trial.id, '0'),
  ];
  assert.deepEqual(
    offersFrom([sample], rows, false).map((r) => r.id),
    ['demo'],
  );
  assert.deepEqual(
    offersFrom([sample], rows, true).map((r) => r.id),
    ['demo', trial.id],
  );
  assert.deepEqual(
    offersFrom(
      [sample],
      [
        listing(sample.node, sample.id, '1'),
        listing(trial.node, trial.id + '-changed', '1'),
      ],
      true,
    ),
    [],
  );
});
void test('a clean dedicated gateway home can restart the same buyer with no wallet', async (t) => {
  const old = process.env.GYBLOS_HOME;
  const home = await mkdtemp(join(tmpdir(), 'gyblos-gw-'));
  process.env.GYBLOS_HOME = home;
  t.after(() => {
    if (old === undefined) delete process.env.GYBLOS_HOME;
    else process.env.GYBLOS_HOME = old;
  });
  const first = await buyerIdentity('7', SOLANA_NETWORKS.MAINNET);
  const policy = await loadBuyerSelectionConfig(process.env);
  assert.ok(policy);
  assert.equal(
    freePolicy(policy),
    true,
    'the default zero-budget buyer must be usable',
  );
  assert.equal(
    freePolicy({ ...policy, request: { ...policy.request, maxAtomic: '1' } }),
    false,
  );
  assert.match(first, /^[a-f0-9]{64}$/);
  assert.equal(await buyerIdentity('7', SOLANA_NETWORKS.MAINNET), first);
  await assert.rejects(() => buyerIdentity('8', SOLANA_NETWORKS.MAINNET));
  await assert.rejects(
    lstat(rolePathIn(process.env, 'buyer', ROLE_KEY_FILES.buyer)),
    { code: 'ENOENT' },
  );
});
