// Synthetic key authorities use an in-memory private store, never wallets or network services.
import assert from 'node:assert/strict';
import { mkdir, mkdtemp, readFile, rm, stat } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';

import { buyerApiKeyPathsIn } from '@gyblos/config/home';
import { openBuyerApiKeys } from '@gyblos/node/buyer-api-key-storage';
import { createBuyerApiKeys } from '@gyblos/node/buyer-api-keys';
import {
  BUYER_API_KEYS,
  BUYER_KEY_CHARGE,
  parseBuyerApiKeysSnapshot,
} from '@gyblos/protocol/buyer-api-keys';

const scope = {
  network: 'synthetic-network',
  mint: '1'.repeat(32),
  payer: '2'.repeat(32),
};
function storage() {
  let saved: string | undefined;
  return {
    read: async () => saved,
    write: async (text: string) => {
      saved = text;
    },
    value: () => saved,
    replace: (text: string) => {
      saved = text;
    },
  };
}
const quote = (amount: string) => ({
  maxAtomic: amount,
  requestId: 'synthetic-request',
  requestDigest: 'a'.repeat(64),
  sellerNodeId: 'b'.repeat(64),
});
void test('a USDC API key reserves before spending and retains its lifetime cap across restart', async () => {
  const files = storage();
  const keys = await createBuyerApiKeys({ files, scope });
  const created = await keys.create('Coding tools', '100');
  assert.equal(keys.authenticate(created.secret), created.id);
  assert.doesNotMatch(files.value() ?? '', new RegExp(created.secret));
  const first = keys.operation(created.id);
  await first.reserve(quote('60'));
  assert.equal((await keys.snapshot()).keys[0]?.reservedAtomic, '60');
  await first.complete('30', BUYER_KEY_CHARGE.SETTLED);
  await keys.close();
  const restored = await createBuyerApiKeys({ files, scope });
  assert.equal(restored.authenticate(created.secret), created.id);
  const next = restored.operation(created.id);
  await assert.rejects(next.reserve(quote('80')), /BUYER_KEY_LIMIT_REACHED/);
  await next.reserve(quote('70'));
  await next.complete('70', BUYER_KEY_CHARGE.APPROVED);
  assert.deepEqual(
    (await restored.snapshot()).keys.map((key) => [
      key.spentAtomic,
      key.settledAtomic,
      key.approvedAtomic,
      key.reservedAtomic,
    ]),
    [['100', '30', '70', '0']],
  );
  await assert.rejects(
    restored.operation(created.id).reserve(quote('1')),
    /BUYER_KEY_LIMIT_REACHED/,
  );
  const free = restored.operation(created.id);
  await free.reserve(quote('0'));
  await free.complete('0', BUYER_KEY_CHARGE.SETTLED);
  await restored.close();
});
void test('a key keeps only the last four secret characters as its hint, and an older ledger without one still opens', async () => {
  const files = storage();
  const keys = await createBuyerApiKeys({ files, scope });
  const key = await keys.create('Coding tools', '100');
  const hint = key.secret.slice(-BUYER_API_KEYS.HINT_LENGTH);
  assert.equal((await keys.snapshot()).keys[0]?.hint, hint);
  assert.match(hint, BUYER_API_KEYS.HINT_PATTERN);
  const saved = files.value() ?? '';
  assert.ok(saved.includes(`"hint":"${hint}"`));
  assert.equal(
    saved.includes(key.secret.slice(0, -BUYER_API_KEYS.HINT_LENGTH)),
    false,
  );
  await keys.close();
  const older = JSON.parse(saved) as { keys: Array<{ hint?: string }> };
  delete older.keys[0]?.hint;
  files.replace(JSON.stringify(older));
  const restored = await createBuyerApiKeys({ files, scope });
  const listed = (await restored.snapshot()).keys[0];
  assert.equal(listed?.hint, undefined);
  assert.equal(restored.authenticate(key.secret), key.id);
  files.replace(saved.replace(`"hint":"${hint}"`, '"hint":"too-long"'));
  await assert.rejects(
    createBuyerApiKeys({ files, scope }),
    /BUYER_KEY_NEEDS_REVIEW/,
  );
  await restored.close();
});
void test('the key snapshot carries an optional four-character hint and refuses any other hint', () => {
  const key = {
    id: '00000000-0000-4000-8000-000000000001',
    name: 'Synthetic',
    limitAtomic: '100',
    spentAtomic: '0',
    settledAtomic: '0',
    approvedAtomic: '0',
    reservedAtomic: '0',
    revoked: false,
  };
  const snapshot = {
    version: BUYER_API_KEYS.VERSION,
    scope,
    keys: [{ ...key, hint: 'Ab9_' }],
    blocked: false,
  };
  assert.deepEqual(parseBuyerApiKeysSnapshot(snapshot), snapshot);
  assert.deepEqual(
    parseBuyerApiKeysSnapshot({ ...snapshot, keys: [key] }).keys,
    [key],
  );
  for (const hint of ['abc', 'abcde', 'ab/c', ''])
    assert.throws(
      () =>
        parseBuyerApiKeysSnapshot({
          ...snapshot,
          keys: [{ ...key, hint }],
        }),
      /BUYER_KEY_INVALID/,
    );
});
void test('unknown paid reservations survive a restart and cannot be bypassed by creating another key', async () => {
  const files = storage();
  const keys = await createBuyerApiKeys({ files, scope });
  const first = await keys.create('Synthetic', '100');
  await keys.operation(first.id).reserve(quote('100'));
  await keys.close();
  const restored = await createBuyerApiKeys({ files, scope });
  assert.equal((await restored.snapshot()).blocked, true);
  await assert.rejects(
    restored.create('Replacement', '100'),
    /BUYER_KEY_NEEDS_REVIEW/,
  );
  assert.throws(() => restored.operation(first.id), /BUYER_KEY_NEEDS_REVIEW/);
  await restored.revoke(first.id);
  assert.equal(restored.authenticate(first.secret), undefined);
  assert.equal((await restored.snapshot()).keys[0]?.reservedAtomic, '100');
  await restored.close();
});
void test('a key cannot change asset binding, reset its cap, or erase a running obligation by revocation', async () => {
  const files = storage();
  const keys = await createBuyerApiKeys({ files, scope });
  const key = await keys.create('Synthetic', '50');
  const running = keys.operation(key.id);
  await running.reserve(quote('50'));
  await keys.revoke(key.id);
  assert.equal(running.signal.aborted, true);
  await running.complete('40', BUYER_KEY_CHARGE.APPROVED);
  assert.equal((await keys.snapshot()).keys[0]?.spentAtomic, '40');
  await keys.close();
  await assert.rejects(
    createBuyerApiKeys({ files, scope: { ...scope, payer: '3'.repeat(32) } }),
    /BUYER_KEY_NEEDS_REVIEW/,
  );
});
void test('quote authority shrinks with consumption and concurrent reservations, while free requests remain possible', async () => {
  const keys = await createBuyerApiKeys({ files: storage(), scope });
  const key = await keys.create('Synthetic', '100');
  const first = keys.operation(key.id);
  assert.equal(first.ceiling('1000'), '100');
  await first.reserve(quote('60'));
  const second = keys.operation(key.id);
  assert.equal(second.ceiling('1000'), '40');
  assert.equal(second.ceiling('10'), '10');
  await assert.rejects(second.reserve(quote('41')), /BUYER_KEY_LIMIT_REACHED/);
  await second.reserve(quote('40'));
  await second.complete('40', BUYER_KEY_CHARGE.SETTLED);
  await first.complete('60', BUYER_KEY_CHARGE.APPROVED);
  const free = keys.operation(key.id);
  assert.equal(free.ceiling('1000'), '0');
  await free.reserve(quote('0'));
  await free.complete('0', BUYER_KEY_CHARGE.SETTLED);
  await keys.close();
});
void test('concurrent requests cannot reserve the same final allowance', async () => {
  const keys = await createBuyerApiKeys({ files: storage(), scope });
  const key = await keys.create('Synthetic', '100');
  const operations = Array.from({ length: 10 }, () => keys.operation(key.id));
  const results = await Promise.allSettled(
    operations.map((operation) => operation.reserve(quote('100'))),
  );
  assert.equal(
    results.filter((result) => result.status === 'fulfilled').length,
    1,
  );
  assert.equal((await keys.snapshot()).keys[0]?.reservedAtomic, '100');
  await keys.close();
});
void test('failed reservation and failed accounting writes fail closed without dispatch or renewed authority', async () => {
  for (const completed of [false, true]) {
    const files = storage();
    const keys = await createBuyerApiKeys({ files, scope });
    const key = await keys.create('Synthetic', '100');
    const operation = keys.operation(key.id);
    if (completed) await operation.reserve(quote('100'));
    files.write = async () => {
      throw new Error('synthetic disk failure');
    };
    await assert.rejects(
      completed
        ? operation.complete('60', BUYER_KEY_CHARGE.SETTLED)
        : operation.reserve(quote('100')),
      /BUYER_KEY_NEEDS_REVIEW/,
    );
    assert.equal((await keys.snapshot()).blocked, true);
    assert.throws(() => keys.operation(key.id), /BUYER_KEY_NEEDS_REVIEW/);
    await keys.close();
    const restored = await createBuyerApiKeys({ files, scope });
    assert.equal((await restored.snapshot()).blocked, completed);
    assert.equal(
      (await restored.snapshot()).keys[0]?.reservedAtomic,
      completed ? '100' : '0',
    );
    await restored.close();
  }
});
void test('noncanonical amounts and inconsistent durable key totals are rejected without replacing state', async () => {
  const files = storage();
  const keys = await createBuyerApiKeys({ files, scope });
  for (const value of ['-1', '01', '1.0', '1e6', ' 1', '9'.repeat(21)])
    await assert.rejects(keys.create('Synthetic', value));
  await keys.create('Synthetic', '100');
  await keys.close();
  const saved = files.value()!;
  files.replace(saved.replace('"spentAtomic":"0"', '"spentAtomic":"1"'));
  await assert.rejects(
    createBuyerApiKeys({ files, scope }),
    /BUYER_KEY_NEEDS_REVIEW/,
  );
  assert.notEqual(files.value(), saved);
});
void test('the private disk ledger locks concurrent hosts and reopens with original key consumption', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'gyblos-key-authority-'));
  const environment = { GYBLOS_HOME: join(directory, 'home') };
  await mkdir(join(environment.GYBLOS_HOME, 'buyer'), {
    recursive: true,
    mode: 0o700,
  });
  const keys = await openBuyerApiKeys(environment, scope);
  try {
    const key = await keys.create('Synthetic', '100');
    const operation = keys.operation(key.id);
    await operation.reserve(quote('100'));
    await operation.complete('30', BUYER_KEY_CHARGE.SETTLED);
    const paths = buyerApiKeyPathsIn(environment);
    assert.doesNotMatch(
      await readFile(paths.state, 'utf8'),
      new RegExp(key.secret),
    );
    assert.equal((await stat(paths.state)).mode & 0o777, 0o600);
    await assert.rejects(openBuyerApiKeys(environment, scope));
    await keys.close();
    const restored = await openBuyerApiKeys(environment, scope);
    try {
      assert.equal(restored.authenticate(key.secret), key.id);
      assert.equal((await restored.snapshot()).keys[0]?.spentAtomic, '30');
    } finally {
      await restored.close();
    }
  } finally {
    await keys.close();
    await rm(directory, { recursive: true, force: true });
  }
});

void test('overlapping recovery checks share one proof and complete the abandoned reservation exactly once', async () => {
  let confirm = () => {};
  const proof = new Promise<string>((resolve) => {
    confirm = () => resolve('0');
  });
  let checks = 0;
  const keys = await createBuyerApiKeys({
    files: storage(),
    scope,
    confirmCharge: () => {
      checks++;
      return proof;
    },
  });
  const key = await keys.create('Probe', '100');
  const operation = keys.operation(key.id);
  await operation.reserve(quote('87'));
  await keys.reconcileAbandoned();
  assert.equal(checks, 0);
  operation.abandon();
  assert.equal(checks, 1);
  const before = keys.reconcileAbandoned();
  const during = keys.reconcileAbandoned();
  confirm();
  await Promise.all([before, during]);
  assert.equal(checks, 1);
  assert.equal((await keys.snapshot()).keys[0]?.reservedAtomic, '0');
});

void test('a finalized charge for an abandoned key reservation is applied once across restart', async () => {
  const files = storage();
  const keys = await createBuyerApiKeys({ files, scope });
  const key = await keys.create('Client', '100');
  const op = keys.operation(key.id);
  await op.reserve(quote('80'));
  op.abandon();
  await keys.close();
  const reopened = await createBuyerApiKeys({
    files,
    scope,
    confirmCharge: async () => '17',
  });
  await Promise.all([
    reopened.reconcileAbandoned(),
    reopened.reconcileAbandoned(),
  ]);
  const result = await reopened.snapshot();
  assert.equal(result.blocked, false);
  assert.equal(result.keys[0]?.settledAtomic, '17');
  assert.equal(result.keys[0]?.reservedAtomic, '0');
  assert.equal(result.keys[0]?.spentAtomic, '17');
  await reopened.close();
});

void test('automatic checks stop after exhaustion and an operator can request a fresh proof', async () => {
  let calls = 0;
  let charge: string | undefined;
  const keys = await createBuyerApiKeys({
    files: storage(),
    scope,
    confirmCharge: async () => {
      calls++;
      return charge;
    },
  });
  const key = await keys.create('Client', '100');
  const op = keys.operation(key.id);
  await op.reserve(quote('80'));
  op.abandon();
  await keys.reconcileAbandoned();
  await keys.reconcileAbandoned();
  assert.equal(calls, 1);
  assert.equal((await keys.snapshot()).blocked, true);
  charge = '0';
  await keys.reconcileAbandoned(true);
  assert.equal((await keys.snapshot()).blocked, false);
  await keys.close();
});

void test('a restart settles only provable abandoned pool reservations and keeps the unresolved key blocked until its own proof arrives', async () => {
  const files = storage();
  const first = await createBuyerApiKeys({ files, scope });
  const a = await first.create('Client A', '100');
  const b = await first.create('Client B', '100');
  const opA = first.operation(a.id);
  const opB = first.operation(b.id);
  await opA.reserve({ ...quote('80'), requestId: 'request-alpha' });
  await opB.reserve({
    ...quote('70'),
    requestId: 'request-bravo',
    sellerNodeId: 'c'.repeat(64),
  });
  await first.close();
  let later: string | undefined;
  const keys = await createBuyerApiKeys({
    files,
    scope,
    confirmCharge: async (ref) =>
      ref.requestId === 'request-alpha' ? '15' : later,
  });
  await keys.reconcileAbandoned();
  const firstStatus = await keys.snapshot();
  assert.equal(firstStatus.blocked, true);
  assert.equal(firstStatus.keys.find((k) => k.id === a.id)?.spentAtomic, '15');
  assert.equal(
    firstStatus.keys.find((k) => k.id === b.id)?.reservedAtomic,
    '70',
  );
  later = '23';
  await keys.reconcileAbandoned(true);
  const final = await keys.snapshot();
  assert.equal(final.blocked, false);
  assert.equal(final.keys.find((k) => k.id === a.id)?.spentAtomic, '15');
  assert.equal(final.keys.find((k) => k.id === b.id)?.spentAtomic, '23');
  await keys.close();
});

void test('two abandoned reservations naming the same seller request cannot consume the same proof twice', async () => {
  const files = storage();
  const first = await createBuyerApiKeys({ files, scope });
  const a = await first.create('A', '100');
  const b = await first.create('B', '100');
  await first.operation(a.id).reserve(quote('50'));
  await first.operation(b.id).reserve(quote('50'));
  await first.close();
  let reads = 0;
  const reopened = await createBuyerApiKeys({
    files,
    scope,
    confirmCharge: async () => {
      reads++;
      return '12';
    },
  });
  await reopened.reconcileAbandoned();
  const snapshot = await reopened.snapshot();
  assert.equal(reads, 0);
  assert.equal(snapshot.blocked, true);
  assert.deepEqual(
    snapshot.keys.map((k) => k.spentAtomic),
    ['0', '0'],
  );
  await reopened.close();
});
