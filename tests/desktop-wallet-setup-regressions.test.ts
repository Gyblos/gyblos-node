// Regression cases use disposable keys and paths, never an installed user wallet.
import assert from 'node:assert/strict';
import { readFile, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { test } from 'node:test';

import {
  createWalletService,
  WALLET,
  WALLET_STATUS,
} from '@gyblos/desktop/wallet';
import { createBackupCodec } from '@gyblos/desktop/wallet-backup';
import { createWalletSetup } from '@gyblos/desktop/wallet-setup';
import {
  parseSetupRequest,
  SETUP_ACTION,
  SETUP_STATUS,
} from '@gyblos/desktop/wallet-setup-model';

import { absent, fixture } from './support/wallet-restore';

const CANARY = 'synthetic-keychain-canary';

void test('first-run restoration accepts a valid multibyte portable-backup password', async () => {
  await fixture(async ({ home, root, identity, protection }) => {
    const password = 'é'.repeat(6);
    assert.notEqual(
      parseSetupRequest({
        action: SETUP_ACTION.RESTORE,
        password: String.fromCodePoint(0xfeff) + password,
      }),
      null,
    );
    const backup = await createBackupCodec().seal(identity.secret, password);
    assert.notEqual(
      parseSetupRequest({ action: SETUP_ACTION.RESTORE, password }),
      null,
    );
    const path = join(home, 'synthetic-multibyte-backup.json');
    await writeFile(path, backup);
    const setup = createWalletSetup(
      root,
      protection,
      { select: async () => path },
      new AbortController().signal,
    );
    const restored = await setup.run({
      action: SETUP_ACTION.RESTORE,
      password,
    });
    assert.equal(restored.status, SETUP_STATUS.RESTORED);
    assert.equal(restored.address, identity.address);
    await setup.run({ action: SETUP_ACTION.CONTINUE });
    assert.equal((await setup.summary).fundingEnabled, false);
  });
});
void test('a backup bound to first-run identity never initializes a replacement after record loss', async () => {
  await fixture(async ({ root, protection }) => {
    const setup = createWalletSetup(
      root,
      protection,
      { select: async () => null },
      new AbortController().signal,
    );
    const backupWallet = createWalletService(root, protection, setup.summary);
    await setup.run({ action: SETUP_ACTION.CREATE });
    const original = await setup.summary;
    await rm(join(root, WALLET.DIRECTORY), { recursive: true, force: true });
    await assert.rejects(backupWallet.withSecret(async () => true));
    assert.deepEqual(await backupWallet.summary(), original);
    await absent(join(root, WALLET.DIRECTORY));
  });
});
void test('an already-aborted first-run setup never opens the existing secure store', async () => {
  await fixture(async ({ root, protection }) => {
    await createWalletService(root, protection).summary();
    let checks = 0;
    let reads = 0;
    const counted = {
      ...protection,
      available: async () => {
        checks += 1;
        return true;
      },
      decrypt: async (bytes: Buffer) => {
        reads += 1;
        return protection.decrypt(bytes);
      },
    };
    const controller = new AbortController();
    controller.abort();
    const setup = createWalletSetup(
      root,
      counted,
      { select: async () => null },
      controller.signal,
    );
    await setup.summary;
    await setup.settled();
    assert.equal(checks, 0);
    assert.equal(reads, 0);
  });
});
void test('abort while checking store availability prevents a subsequent key read', async () => {
  await fixture(async ({ root, protection }) => {
    await createWalletService(root, protection).summary();
    let enter: () => void = () => {};
    const entered = new Promise<void>((resolve) => {
      enter = resolve;
    });
    let release: (value: boolean) => void = () => {};
    const available = new Promise<boolean>((resolve) => {
      release = resolve;
    });
    let reads = 0;
    const counted = {
      ...protection,
      available: () => {
        enter();
        return available;
      },
      decrypt: async (bytes: Buffer) => {
        reads += 1;
        return protection.decrypt(bytes);
      },
    };
    const controller = new AbortController();
    const setup = createWalletSetup(
      root,
      counted,
      { select: async () => null },
      controller.signal,
    );
    await entered;
    controller.abort();
    release(true);
    await setup.summary;
    await setup.settled();
    assert.equal(reads, 0);
  });
});
void test('a first-time setup that fails before the record exists leaves no marker and can retry', async () => {
  await fixture(async ({ root, protection }) => {
    const dialogs = { select: async () => null };
    const signal = () => new AbortController().signal;
    const failed = createWalletSetup(
      root,
      {
        ...protection,
        encrypt: async () => {
          throw new Error(CANARY);
        },
      },
      dialogs,
      signal(),
    );
    await failed.run({ action: SETUP_ACTION.CREATE });
    const unavailable = await failed.summary;
    assert.equal(unavailable.status, WALLET_STATUS.UNAVAILABLE);
    assert.equal(JSON.stringify(unavailable).includes(CANARY), false);
    await absent(join(root, WALLET.DIRECTORY));
    const unchecked = createWalletSetup(
      root,
      { ...protection, decrypt: async () => CANARY },
      dialogs,
      signal(),
    );
    await unchecked.run({ action: SETUP_ACTION.CREATE });
    assert.equal((await unchecked.summary).status, WALLET_STATUS.UNAVAILABLE);
    await absent(join(root, WALLET.DIRECTORY));
    const restarted = createWalletSetup(root, protection, dialogs, signal());
    assert.equal((await restarted.state()).status, SETUP_STATUS.CHOICE);
    await restarted.run({ action: SETUP_ACTION.CREATE });
    const created = await restarted.summary;
    assert.equal(created.status, WALLET_STATUS.READY);
    assert.match(created.address ?? '', /^[1-9A-HJ-NP-Za-km-z]{32,44}$/);
  });
});
void test('an existing wallet with an unreadable record still needs recovery and keeps it', async () => {
  await fixture(async ({ root, protection }) => {
    const original = await createWalletService(root, protection).summary();
    const record = join(root, WALLET.DIRECTORY, WALLET.RECORD);
    const before = await readFile(record);
    const setup = createWalletSetup(
      root,
      {
        ...protection,
        decrypt: async () => {
          throw new Error(CANARY);
        },
      },
      { select: async () => null },
      new AbortController().signal,
    );
    await setup.run({ action: SETUP_ACTION.CREATE });
    const blocked = await setup.summary;
    assert.equal(blocked.status, WALLET_STATUS.RECOVERY_REQUIRED);
    assert.equal(blocked.address, null);
    assert.equal(JSON.stringify(blocked).includes(CANARY), false);
    assert.deepEqual(await readFile(record), before);
    assert.deepEqual(
      await createWalletService(root, protection).summary(),
      original,
    );
  });
});
