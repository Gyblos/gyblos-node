// Product startup and Settings use this coordinator, with synthetic dialogs/stores.
// All homes and identities are disposable; no real keystore, key or provider access.
import assert from 'node:assert/strict';
import { mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import test from 'node:test';

import { desktopWalletLibraryPaths } from '@gyblos/config/home-desktop';
import {
  BACKUP_ACTION,
  BACKUP_RESULT,
  createWalletService,
  WALLET,
  WALLET_PROVIDER,
  WALLET_STATUS,
} from '@gyblos/desktop/wallet';
import {
  WALLET_SETTINGS_ACTION,
  WALLET_SETTINGS_RESULT,
} from '@gyblos/desktop/wallet-settings-model';

import { fixture } from './support/desktop-wallet-session';
import { TEST_BACKUP_PASSWORD } from './support/portable-backup-fixture';

for (const provider of Object.values(WALLET_PROVIDER)) {
  void test(`explicit wallet access prepares once; Settings restore/select/backup survives reopen with injected ${provider}`, async (context) => {
    const f = await fixture(context);
    f.protection.provider = provider;
    const session = f.open();
    const first = await session.activate();
    assert.equal(first.wallet.status, WALLET_STATUS.READY);
    assert.ok(first.wallet.address);
    const original = await readFile(
      join(f.root, WALLET.DIRECTORY, WALLET.RECORD),
    );
    assert.equal(await session.chooseRecovery(), 'restore.json');
    assert.equal(
      await session.run({
        action: WALLET_SETTINGS_ACTION.RESTORE,
        password: TEST_BACKUP_PASSWORD,
      }),
      WALLET_SETTINGS_RESULT.RESTORED,
    );
    let view = await session.collection();
    assert.equal(view.wallet.address, first.wallet.address);
    assert.equal(view.wallets.length, 2);
    assert.equal(
      await session.run({
        action: WALLET_SETTINGS_ACTION.SELECT,
        address: f.imported.address,
      }),
      WALLET_SETTINGS_RESULT.SELECTED,
    );
    f.dialogs.select = async () => f.saved;
    assert.equal(
      await session.backup({
        address: f.imported.address,
        action: BACKUP_ACTION.CREATE,
        password: TEST_BACKUP_PASSWORD,
      }),
      BACKUP_RESULT.VERIFIED,
    );
    assert.equal(
      await session.backup({
        address: f.imported.address,
        action: BACKUP_ACTION.VERIFY,
        password: TEST_BACKUP_PASSWORD,
      }),
      BACKUP_RESULT.VERIFIED,
    );
    view = await f.open().activate();
    assert.equal(view.wallet.address, f.imported.address);
    assert.equal(view.wallet.backupVerified, true);
    assert.equal(
      view.wallets.find((wallet) => wallet.address === first.wallet.address)
        ?.backupVerified,
      false,
    );
    assert.ok(view.wallets.every((wallet) => wallet.fundingEnabled === false));
    assert.deepEqual(
      await readFile(join(f.root, WALLET.DIRECTORY, WALLET.RECORD)),
      original,
    );
  });
}
void test('duplicate and wrong-password restoration preserve both wallets and selection', async (context) => {
  const f = await fixture(context);
  const session = f.open();
  const initial = await session.activate();
  assert.equal(await session.chooseRecovery(), 'restore.json');
  assert.equal(
    await session.run({
      action: WALLET_SETTINGS_ACTION.RESTORE,
      password: 'wrong password',
    }),
    WALLET_SETTINGS_RESULT.FAILED,
  );
  assert.equal(
    (await session.collection()).wallet.address,
    initial.wallet.address,
  );
  assert.equal(await session.chooseRecovery(), 'restore.json');
  assert.equal(
    await session.run({
      action: WALLET_SETTINGS_ACTION.RESTORE,
      password: TEST_BACKUP_PASSWORD,
    }),
    WALLET_SETTINGS_RESULT.RESTORED,
  );
  assert.equal(await session.chooseRecovery(), 'restore.json');
  assert.equal(
    await session.run({
      action: WALLET_SETTINGS_ACTION.RESTORE,
      password: TEST_BACKUP_PASSWORD,
    }),
    WALLET_SETTINGS_RESULT.EXISTS,
  );
  assert.equal((await session.collection()).wallets.length, 2);
});
void test('closing during explicitly approved encryption waits for settlement and does not publish a ready UI', async (context) => {
  const f = await fixture(context);
  let release: () => void = () => {};
  let entered: () => void = () => {};
  const blocked = new Promise<void>((resolve) => {
    release = resolve;
  });
  const reached = new Promise<void>((resolve) => {
    entered = resolve;
  });
  const encrypt = f.protection.encrypt;
  f.protection.encrypt = async (text) => {
    entered();
    await blocked;
    return encrypt(text);
  };
  const session = f.open();
  const activating = session.activate();
  await reached;
  f.controller.abort();
  let done = false;
  const settling = session.settled().then(() => {
    done = true;
  });
  await Promise.resolve();
  assert.equal(done, false);
  release();
  await settling;
  assert.equal((await activating).wallet.status, WALLET_STATUS.UNAVAILABLE);
  assert.equal(
    (await createWalletService(f.root, f.protection).summary()).status,
    WALLET_STATUS.READY,
  );
});
void test('an already aborted startup does not create a root or consult encryption', async (context) => {
  const f = await fixture(context);
  f.controller.abort();
  let availability = 0;
  f.protection.available = async () => {
    availability++;
    return true;
  };
  const session = f.open();
  assert.equal(
    (await session.activate()).wallet.status,
    WALLET_STATUS.UNAVAILABLE,
  );
  assert.equal(availability, 0);
  await assert.rejects(
    readFile(join(f.root, WALLET.DIRECTORY, WALLET.RECORD)),
    { code: 'ENOENT' },
  );
});
void test('existing incomplete library never initializes a replacement original wallet', async (context) => {
  const f = await fixture(context);
  await mkdir(f.root, { mode: 0o700 });
  await mkdir(desktopWalletLibraryPaths(f.root).directory, { mode: 0o700 });
  const session = f.open();
  assert.equal(
    (await session.activate()).wallet.status,
    WALLET_STATUS.RECOVERY_REQUIRED,
  );
  await assert.rejects(
    readFile(join(f.root, WALLET.DIRECTORY, WALLET.RECORD)),
    { code: 'ENOENT' },
  );
});
void test('blocked secure storage opens the app without creating an unprotected wallet', async (context) => {
  const f = await fixture(context);
  f.protection.available = async () => false;
  const session = f.open();
  assert.equal(
    (await session.activate()).wallet.status,
    WALLET_STATUS.UNAVAILABLE,
  );
  assert.equal(
    await session.run({
      action: WALLET_SETTINGS_ACTION.RESTORE,
      password: TEST_BACKUP_PASSWORD,
    }),
    WALLET_SETTINGS_RESULT.UNAVAILABLE,
  );
  await assert.rejects(
    readFile(join(f.root, WALLET.DIRECTORY, WALLET.RECORD)),
    { code: 'ENOENT' },
  );
});
void test('operations are mutually exclusive and closing a native dialog retains original custody', async (context) => {
  const f = await fixture(context);
  const session = f.open();
  const before = await session.activate();
  let entered: () => void = () => {};
  let release: (path: string | null) => void = () => {};
  const reached = new Promise<void>((resolve) => {
    entered = resolve;
  });
  const selected = new Promise<string | null>((resolve) => {
    release = resolve;
  });
  f.dialogs.select = () => {
    entered();
    return selected;
  };
  const restoring = session.chooseRecovery();
  await reached;
  assert.equal(
    await session.run({
      action: WALLET_SETTINGS_ACTION.SELECT,
      address: before.wallet.address,
    }),
    WALLET_SETTINGS_RESULT.BUSY,
  );
  assert.equal(
    await session.backup({
      address: before.wallet.address,
      action: BACKUP_ACTION.CREATE,
      password: TEST_BACKUP_PASSWORD,
    }),
    BACKUP_RESULT.BUSY,
  );
  f.controller.abort();
  let done = false;
  const settling = session.settled().then(() => {
    done = true;
  });
  await Promise.resolve();
  assert.equal(done, false);
  release(f.path);
  assert.equal(await restoring, null);
  await settling;
  assert.equal(
    (await createWalletService(f.root, f.protection).summary()).address,
    before.wallet.address,
  );
});

void test('stored wallet detection distinguishes an existing locked wallet without a profile marker', async (context) => {
  const f = await fixture(context);
  const original = await f.open().activate();
  const reopened = f.open();
  assert.equal(await reopened.hasStoredWallet(), true);
  assert.equal((await reopened.summary()).status, WALLET_STATUS.LOCKED);
  assert.equal(
    (await reopened.activate()).wallet.address,
    original.wallet.address,
  );
});

void test('restore requires prior file selection and never opens a dialog after receiving the password', async (context) => {
  const f = await fixture(context);
  const session = f.open();
  const original = await session.activate();
  const select = context.mock.method(f.dialogs, 'select');
  const result = await session.run({
    action: WALLET_SETTINGS_ACTION.RESTORE,
    password: TEST_BACKUP_PASSWORD,
  });
  assert.equal(select.mock.callCount(), 0);
  assert.equal(result, WALLET_SETTINGS_RESULT.FAILED);
  assert.equal((await session.summary()).address, original.wallet.address);
});

void test('unlock never replaces a wallet removed after detection', async (context) => {
  const f = await fixture(context);
  await f.open().activate();
  const session = f.open();
  assert.equal(await session.hasStoredWallet(), true);
  await rm(f.root, { recursive: true });
  assert.notEqual(
    (await session.activate(true)).wallet.status,
    WALLET_STATUS.READY,
  );
  await assert.rejects(
    readFile(join(f.root, WALLET.DIRECTORY, WALLET.RECORD)),
    { code: 'ENOENT' },
  );
});
void test('file-first restore on a clean home installs only the selected identity', async (context) => {
  const f = await fixture(context);
  const session = f.open();
  assert.equal(await session.hasStoredWallet(), false);
  assert.equal(await session.chooseRecovery(), 'restore.json');
  await assert.rejects(
    readFile(join(f.root, WALLET.DIRECTORY, WALLET.RECORD)),
    { code: 'ENOENT' },
  );
  await writeFile(f.path, 'replaced');
  assert.equal(
    await session.run({
      action: WALLET_SETTINGS_ACTION.RESTORE,
      password: TEST_BACKUP_PASSWORD,
    }),
    WALLET_SETTINGS_RESULT.RESTORED,
  );
  const view = await session.collection();
  assert.equal(view.wallet.address, f.imported.address);
  assert.equal(view.wallet.backupVerified, true);
  assert.equal(view.wallets.length, 1);
});

void test('a discarded picker cannot rearm recovery after its form closes', async (t) => {
  const f = await fixture(t);
  const session = f.open();
  const original = await session.activate();
  let release: (path: string) => void = () => {};
  const file = new Promise<string>((resolve) => {
    release = resolve;
  });
  let entered: () => void = () => {};
  const visible = new Promise<void>((resolve) => {
    entered = resolve;
  });
  f.dialogs.select = () => {
    entered();
    return file;
  };
  const pick = session.chooseRecovery();
  await visible;
  session.discardRecovery();
  release(f.path);
  const picked = await pick;
  const result = await session.run({
    action: WALLET_SETTINGS_ACTION.RESTORE,
    password: TEST_BACKUP_PASSWORD,
  });
  assert.equal(result, WALLET_SETTINGS_RESULT.FAILED);
  assert.equal(picked, null);
  assert.deepEqual((await session.collection()).wallets, original.wallets);
});
void test('secure storage refusal during initial restore is distinct from a bad password', async (t) => {
  const f = await fixture(t);
  f.protection.available = async () => false;
  const session = f.open();
  await session.chooseRecovery();
  assert.equal(
    await session.run({
      action: WALLET_SETTINGS_ACTION.RESTORE,
      password: TEST_BACKUP_PASSWORD,
    }),
    WALLET_SETTINGS_RESULT.UNAVAILABLE,
  );
});
for (const [label, at] of [
  ['post-write', 2],
  ['post-import', 3],
] as const) {
  void test(
    label + ' verification failure preserves the record and leaves empty setup',
    async (t) => {
      const f = await fixture(t);
      const decrypt = f.protection.decrypt;
      let calls = 0;
      f.protection.decrypt = async (bytes) => {
        if (++calls >= at) throw new Error('synthetic failure');
        return decrypt(bytes);
      };
      const session = f.open();
      await session.chooseRecovery();
      const result = await session.run({
        action: WALLET_SETTINGS_ACTION.RESTORE,
        password: TEST_BACKUP_PASSWORD,
      });
      assert.equal(await session.hasStoredWallet(), true);
      assert.equal(result, WALLET_SETTINGS_RESULT.RECOVERY_REQUIRED);
      assert.equal(
        (await session.summary()).status,
        WALLET_STATUS.RECOVERY_REQUIRED,
      );
      f.protection.decrypt = decrypt;
      assert.equal(
        (await f.open().activate(true)).wallet.address,
        f.imported.address,
      );
    },
  );
}
