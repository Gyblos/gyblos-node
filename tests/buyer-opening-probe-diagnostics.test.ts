import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdir, writeFile } from 'node:fs/promises';
import { dirname } from 'node:path';
import { test } from 'node:test';

import { BUYER_OPENING_RECONCILE_DIAGNOSTICS } from '@gyblos/buyer/constants';
import { desktopOpeningPaths } from '@gyblos/config/home-desktop';
import { SESSION_CODES } from '@gyblos/protocol/payment-session';
import {
  DIAGNOSTIC_CAUSES,
  PRIVATE_FILE_CODES,
} from '@gyblos/runtime/constants';
import { diagnosticCause } from '@gyblos/runtime/diagnostics';
import {
  acquireProcessLock,
  PrivateFileError,
} from '@gyblos/runtime/private-file';

import { channelPaths, reconciler, unsentRig } from './support/unsent-opening';

void test('a probe that cannot take the channel journal lock records the private-file code and a real cause', async (t) => {
  const { rig, local, records, released, release, pool, entries } =
    await unsentRig(t);
  const lock = await acquireProcessLock(channelPaths(rig).lock);
  t.after(() => lock.release());
  const reconcile = reconciler(local.rpc, release, records);

  const result = await reconcile(
    pool,
    entries,
    {},
    new AbortController().signal,
  );

  assert.equal(result, false);
  assert.deepEqual(released, []);
  assert.equal(records.length, 1);
  assert.equal(records[0]!.component, 'buyer-channel');
  assert.equal(records[0]!.operation, 'reconcile-opening');
  assert.equal(records[0]!.phase, 'reconcile');
  assert.equal(records[0]!.outcome, 'failure');
  assert.equal(records[0]!.code, PRIVATE_FILE_CODES.UNAVAILABLE);
  assert.equal(records[0]!.cause, DIAGNOSTIC_CAUSES.UNAVAILABLE);
  assert.equal(JSON.stringify(records).includes(rig.root), false);
});

void test('diagnosticCause names a private-file failure unavailable and leaves other errors unknown', () => {
  assert.equal(
    diagnosticCause(new PrivateFileError()),
    DIAGNOSTIC_CAUSES.UNAVAILABLE,
  );
  assert.equal(diagnosticCause(new Error('other')), DIAGNOSTIC_CAUSES.UNKNOWN);
});

void test('the reconcile catalog, which prepare-channel reuses, accepts the private-file code', () => {
  assert.ok(
    BUYER_OPENING_RECONCILE_DIAGNOSTICS.codes.includes(
      PRIVATE_FILE_CODES.UNAVAILABLE,
    ),
  );
});

void test('a stale desktop opening record does not stop a proven absence from releasing a pending opening', async (t) => {
  const { rig, local, records, released, release, pool, entries } =
    await unsentRig(t);
  const desktop = desktopOpeningPaths({ GYBLOS_HOME: rig.root });
  await mkdir(dirname(desktop.state), { recursive: true });
  await writeFile(
    desktop.state,
    `used${randomUUID()}\n` +
      JSON.stringify({
        channelId: rig.terms.buyer,
        sellerNodeId: rig.terms.sellerNodeId,
        requestId: '11'.repeat(16),
        baseAtomic: '0',
      }),
  );
  const reconcile = reconciler(local.rpc, release, records);

  const result = await reconcile(
    pool,
    entries,
    {},
    new AbortController().signal,
  );

  assert.equal(result, true);
  assert.equal(released.length, 1);
  assert.equal(records[0]!.code, SESSION_CODES.OPENING_ABSENT);
});
