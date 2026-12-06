import assert from 'node:assert/strict';
import { access, mkdir, readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { test } from 'node:test';

import {
  createWalletService,
  WALLET,
  WALLET_STATUS,
} from '@gyblos/desktop/wallet';
import {
  WALLET_DIAGNOSTIC_CODES,
  WALLET_DIAGNOSTIC_PHASES,
  WALLET_DIAGNOSTICS,
} from '@gyblos/desktop/wallet-constants';
import { walletFailure } from '@gyblos/desktop/wallet-diagnostics';
import { createDesktopWalletSession } from '@gyblos/desktop/wallet-session';
import type { DiagnosticRecord } from '@gyblos/runtime/diagnostics';

import { absent, fixture } from './support/wallet-restore';

const CANARY = 'synthetic-secret-canary';

void test('a refused wallet creation reports one content-free record and leaves no marker', async () => {
  await fixture(async ({ root, protection }) => {
    const records: DiagnosticRecord[] = [];
    const report = walletFailure((record) => records.push(record));
    const summary = await createWalletService(
      root,
      {
        ...protection,
        encrypt: async () => {
          throw new Error(`${CANARY} at ${root}`);
        },
      },
      undefined,
      report,
    ).summary();
    assert.equal(summary.status, WALLET_STATUS.UNAVAILABLE);
    assert.equal(records.length, 1);
    const record = records[0]!;
    assert.equal(record.component, WALLET_DIAGNOSTICS.component);
    assert.equal(record.operation, WALLET_DIAGNOSTICS.operation);
    assert.equal(record.phase, WALLET_DIAGNOSTIC_PHASES.PROTECT);
    assert.equal(record.code, WALLET_DIAGNOSTIC_CODES.CREATE_FAILED);
    assert.equal(JSON.stringify(records).includes(CANARY), false);
    assert.equal(JSON.stringify(records).includes(root), false);
    await absent(join(root, WALLET.DIRECTORY));
  });
});
void test('an unreadable fresh record keeps the wallet and records the cleanup failure', async () => {
  await fixture(async ({ root, protection }) => {
    const records: DiagnosticRecord[] = [];
    const report = walletFailure((record) => records.push(record));
    let reads = 0;
    const summary = await createWalletService(
      root,
      {
        ...protection,
        decrypt: async (bytes: Buffer) => {
          reads += 1;
          if (reads > 1) throw new Error(`${CANARY} at ${root}`);
          return protection.decrypt(bytes);
        },
      },
      undefined,
      report,
    ).summary();
    assert.equal(summary.status, WALLET_STATUS.RECOVERY_REQUIRED);
    assert.equal(
      JSON.stringify(records.map((record) => [record.phase, record.code])),
      JSON.stringify([
        [
          WALLET_DIAGNOSTIC_PHASES.VERIFY,
          WALLET_DIAGNOSTIC_CODES.CREATE_FAILED,
        ],
        [
          WALLET_DIAGNOSTIC_PHASES.CLEANUP,
          WALLET_DIAGNOSTIC_CODES.CLEANUP_FAILED,
        ],
      ]),
    );
    assert.equal(JSON.stringify(records).includes(CANARY), false);
    assert.match(
      await readFile(join(root, WALLET.DIRECTORY, WALLET.RECORD), 'utf8'),
      /^\{/,
    );
    assert.equal(
      (await createWalletService(root, protection).summary()).status,
      WALLET_STATUS.READY,
    );
  });
});
void test('an unreadable existing wallet records no creation failure', async () => {
  await fixture(async ({ root, protection }) => {
    await createWalletService(root, protection).summary();
    const records: DiagnosticRecord[] = [];
    const report = walletFailure((record) => records.push(record));
    const summary = await createWalletService(
      root,
      {
        ...protection,
        decrypt: async () => {
          throw new Error(`${CANARY} at ${root}`);
        },
      },
      undefined,
      report,
    ).summary();
    assert.equal(summary.status, WALLET_STATUS.RECOVERY_REQUIRED);
    assert.deepEqual(records, []);
  });
});
void test('a write failure during creation leaves no wallet and retries from the session', async (context) => {
  if (process.platform === 'win32')
    return context.skip('POSIX directory permissions');
  await fixture(async ({ root, protection }) => {
    await mkdir(root, { mode: WALLET.PRIVATE_DIRECTORY });
    const records: DiagnosticRecord[] = [];
    const report = walletFailure((record) => records.push(record));
    const session = createDesktopWalletSession(
      root,
      protection,
      {
        approve: async () => false,
        save: async () => null,
        select: async () => null,
      },
      new AbortController().signal,
      async () => true,
      undefined,
      report,
    );
    const previous = process.umask(0o277);
    let failed;
    try {
      failed = await session.activate();
    } finally {
      process.umask(previous);
    }
    assert.equal(failed.wallet.status, WALLET_STATUS.UNAVAILABLE);
    await assert.rejects(access(join(root, WALLET.DIRECTORY)), {
      code: 'ENOENT',
    });
    assert.equal(
      JSON.stringify(records.map((record) => [record.phase, record.code])),
      JSON.stringify([
        [
          WALLET_DIAGNOSTIC_PHASES.PUBLISH,
          WALLET_DIAGNOSTIC_CODES.CREATE_FAILED,
        ],
      ]),
    );
    assert.equal(JSON.stringify(records).includes(CANARY), false);
    assert.equal(JSON.stringify(records).includes(root), false);
    const retried = await session.activate();
    assert.equal(retried.wallet.status, WALLET_STATUS.READY);
    assert.match(retried.wallet.address ?? '', /^[1-9A-HJ-NP-Za-km-z]{32,44}$/);
  });
});
