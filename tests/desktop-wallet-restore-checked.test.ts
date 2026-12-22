import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';

import { createWalletService } from '@gyblos/desktop/wallet';
import { createBackupCodec } from '@gyblos/desktop/wallet-backup';
import {
  WALLET_DIAGNOSTIC_CODES,
  WALLET_DIAGNOSTIC_PHASES,
} from '@gyblos/desktop/wallet-constants';
import {
  createWalletLibrary,
  WALLET_LIBRARY_ERROR,
} from '@gyblos/desktop/wallet-library';

import {
  disposableIdentity,
  disposableProtection,
  TEST_BACKUP_PASSWORD,
} from './support/portable-backup-fixture';

async function fixture(context: { after(fn: () => Promise<void>): void }) {
  const home = await mkdtemp(join(tmpdir(), 'gyblos-restore-checked-'));
  context.after(() => rm(home, { recursive: true, force: true }));
  const root = join(home, 'desktop');
  const protection = disposableProtection();
  const initial = await createWalletService(root, protection).summary();
  const recovered = disposableIdentity();
  const backup = await createBackupCodec().seal(
    recovered.secret,
    TEST_BACKUP_PASSWORD,
  );
  const library = createWalletLibrary(root, protection);
  return { root, protection, initial, recovered, backup, library };
}

void test('only a restore that opened the wallet from its file counts as a checked recovery file', async (context) => {
  const f = await fixture(context);
  const checked = async (address: string) =>
    (await createWalletLibrary(f.root, f.protection).summary()).wallets.find(
      (item) => item.address === address,
    )?.backupVerified;
  const imported = disposableIdentity();
  await f.library.adopt(imported.secret);
  assert.equal(await checked(imported.address), false);
  await assert.rejects(f.library.restore(f.backup, 'wrong password 123'));
  assert.equal(await checked(f.recovered.address), undefined);
  const existing = await createBackupCodec().seal(
    imported.secret,
    TEST_BACKUP_PASSWORD,
  );
  await assert.rejects(f.library.restore(existing, TEST_BACKUP_PASSWORD), {
    code: WALLET_LIBRARY_ERROR.EXISTS,
  });
  assert.equal(await checked(imported.address), false);
  await f.library.restore(f.backup, TEST_BACKUP_PASSWORD);
  assert.equal(await checked(f.recovered.address), true);
  assert.equal(await checked(f.initial.address!), false);
});

void test('a restore stays usable but unchecked when the check cannot be recorded', async (context) => {
  const f = await fixture(context);
  const encrypt = f.protection.encrypt;
  f.protection.encrypt = async (text) => {
    if (text.includes('"mac":') && text.includes('"backupFormat":'))
      throw new Error('synthetic');
    return encrypt(text);
  };
  const reports: string[] = [];
  const library = createWalletLibrary(f.root, f.protection, (phase, code) => {
    reports.push(phase + ':' + code);
  });
  const restored = await library.restore(f.backup, TEST_BACKUP_PASSWORD);
  assert.equal(restored.address, f.recovered.address);
  assert.equal(restored.backupVerified, false);
  assert.deepEqual(reports, [
    WALLET_DIAGNOSTIC_PHASES.VERIFY +
      ':' +
      WALLET_DIAGNOSTIC_CODES.BACKUP_RECORD_FAILED,
  ]);
  await library.select(f.recovered.address);
  assert.equal((await library.summary()).activeAddress, f.recovered.address);
});
