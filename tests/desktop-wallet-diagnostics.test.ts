import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import {
  access,
  chmod,
  mkdir,
  mkdtemp,
  readdir,
  readFile,
  rm,
  writeFile,
} from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';

import {
  DESKTOP_WALLET_LIBRARY,
  desktopWalletLibraryPaths,
} from '@gyblos/config/home-desktop';
import {
  createWalletService,
  WALLET,
  WALLET_STATUS,
} from '@gyblos/desktop/wallet';
import {
  WALLET_DIAGNOSTIC_CODES,
  WALLET_DIAGNOSTIC_PHASES,
  WALLET_DIAGNOSTICS,
  WALLET_LIBRARY_DIAGNOSTIC_CODES,
  WALLET_LIBRARY_DIAGNOSTIC_PHASES,
  WALLET_LIBRARY_DIAGNOSTICS,
} from '@gyblos/desktop/wallet-constants';
import {
  walletFailure,
  walletLibraryFailure,
} from '@gyblos/desktop/wallet-diagnostics';
import {
  createWalletLibrary,
  WALLET_LIBRARY_ERROR,
} from '@gyblos/desktop/wallet-library';
import { createDesktopWalletSession } from '@gyblos/desktop/wallet-session';
import type { DiagnosticRecord } from '@gyblos/runtime/diagnostics';

import { disposableProtection } from './support/portable-backup-fixture';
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

function exitedPid() {
  const child = spawnSync(process.execPath, ['--version']);
  assert.ok(child.pid);
  return child.pid;
}
async function canaryHome() {
  return mkdtemp(join(tmpdir(), `gyblos-${CANARY}-`));
}
function assertContentFree(records: DiagnosticRecord[], home: string) {
  const text = JSON.stringify(records);
  assert.equal(text.includes(CANARY), false);
  assert.equal(text.includes(home), false);
  assert.equal(text.includes('EACCES'), false);
}

void test('an unreadable lock owner record stays busy and records one content-free read failure', async (context) => {
  if (process.getuid?.() === 0)
    return context.skip('root bypasses directory permissions');
  const home = await canaryHome();
  const root = join(home, 'desktop');
  const paths = desktopWalletLibraryPaths(root);
  try {
    const protection = disposableProtection();
    await createWalletService(root, protection).summary();
    await mkdir(paths.lock, { mode: WALLET.PRIVATE_DIRECTORY });
    await writeFile(paths.lockOwner, String(process.pid), {
      mode: WALLET.PRIVATE_FILE,
    });
    await chmod(paths.lock, 0o000);
    const records: DiagnosticRecord[] = [];
    const library = createWalletLibrary(
      root,
      protection,
      walletLibraryFailure((record) => records.push(record)),
    );
    await assert.rejects(library.summary(), {
      code: WALLET_LIBRARY_ERROR.BUSY,
    });
    assert.equal(records.length, 1);
    const record = records[0]!;
    assert.equal(record.component, WALLET_LIBRARY_DIAGNOSTICS.component);
    assert.equal(record.operation, WALLET_LIBRARY_DIAGNOSTICS.operation);
    assert.equal(record.phase, WALLET_LIBRARY_DIAGNOSTIC_PHASES.READ);
    assert.equal(record.code, WALLET_LIBRARY_DIAGNOSTIC_CODES.OWNER_READ_FAILED);
    assert.equal(record.level, 'warn');
    assertContentFree(records, home);
  } finally {
    await chmod(paths.lock, WALLET.PRIVATE_DIRECTORY).catch(() => undefined);
    await rm(home, { recursive: true, force: true });
  }
});

void test('a failed removal of a taken-over lock directory is recorded and the takeover still succeeds', async (context) => {
  if (process.getuid?.() === 0)
    return context.skip('root bypasses directory permissions');
  const home = await canaryHome();
  const root = join(home, 'desktop');
  try {
    const protection = disposableProtection();
    const initial = await createWalletService(root, protection).summary();
    const paths = desktopWalletLibraryPaths(root);
    await mkdir(paths.lock, { mode: WALLET.PRIVATE_DIRECTORY });
    await writeFile(paths.lockOwner, String(exitedPid()), {
      mode: WALLET.PRIVATE_FILE,
    });
    const stuck = join(paths.lock, 'stuck');
    await mkdir(stuck, { mode: WALLET.PRIVATE_DIRECTORY });
    await writeFile(join(stuck, 'item'), 'x', { mode: WALLET.PRIVATE_FILE });
    await chmod(stuck, 0o500);
    const records: DiagnosticRecord[] = [];
    const summary = await createWalletLibrary(
      root,
      protection,
      walletLibraryFailure((record) => records.push(record)),
    ).summary();
    assert.equal(summary.activeAddress, initial.address);
    assert.equal(
      JSON.stringify(records.map((record) => [record.phase, record.code])),
      JSON.stringify([
        [
          WALLET_LIBRARY_DIAGNOSTIC_PHASES.CLEANUP,
          WALLET_LIBRARY_DIAGNOSTIC_CODES.CLEANUP_FAILED,
        ],
      ]),
    );
    assertContentFree(records, home);
  } finally {
    for (const name of await readdir(root).catch(() => [] as string[]))
      if (
        name.startsWith(
          `${DESKTOP_WALLET_LIBRARY.LOCK}.${DESKTOP_WALLET_LIBRARY.RETIRED}-`,
        )
      )
        await chmod(join(root, name, 'stuck'), WALLET.PRIVATE_DIRECTORY).catch(
          () => undefined,
        );
    await rm(home, { recursive: true, force: true });
  }
});

void test('a release that fails after a failed operation is recorded separately with no content', async (context) => {
  if (process.getuid?.() === 0)
    return context.skip('root bypasses directory permissions');
  const home = await canaryHome();
  const root = join(home, 'desktop');
  try {
    const protection = disposableProtection();
    await createWalletService(root, protection).summary();
    let armed = true;
    const records: DiagnosticRecord[] = [];
    const library = createWalletLibrary(
      root,
      {
        ...protection,
        decrypt: async (bytes) => {
          if (armed) {
            armed = false;
            await chmod(root, 0o500);
            throw new Error(`${CANARY} at ${root}`);
          }
          return protection.decrypt(bytes);
        },
      },
      walletLibraryFailure((record) => records.push(record)),
    );
    await assert.rejects(library.summary(), {
      code: WALLET_LIBRARY_ERROR.RECOVERY_REQUIRED,
    });
    assert.equal(
      JSON.stringify(records.map((record) => [record.phase, record.code])),
      JSON.stringify([
        [
          WALLET_LIBRARY_DIAGNOSTIC_PHASES.RELEASE,
          WALLET_LIBRARY_DIAGNOSTIC_CODES.RELEASE_FAILED,
        ],
      ]),
    );
    assertContentFree(records, home);
  } finally {
    await chmod(root, WALLET.PRIVATE_DIRECTORY).catch(() => undefined);
    await rm(home, { recursive: true, force: true });
  }
});
