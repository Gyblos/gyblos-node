import assert from 'node:assert/strict';
import {
  access,
  mkdir,
  mkdtemp,
  readFile,
  rm,
  writeFile,
} from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';

import { createKeyPairSignerFromBytes } from '@solana/kit';

import { buyerApiKeyPathsIn, DEVNET_USDC } from '@gyblos/config';
import {
  BACKUP_ACTION,
  BACKUP_RESULT,
  createWalletService,
  WALLET,
  WALLET_STATUS,
} from '@gyblos/desktop/wallet';
import { createBackupCodec } from '@gyblos/desktop/wallet-backup';
import { createDesktopWalletSession } from '@gyblos/desktop/wallet-session';
import {
  WALLET_SETTINGS_ACTION,
  WALLET_SETTINGS_RESULT,
} from '@gyblos/desktop/wallet-settings-model';

import { setupBuyer } from './support/buyer-home';
import {
  disposableIdentity,
  disposableProtection,
  TEST_BACKUP_PASSWORD,
} from './support/portable-backup-fixture';

async function profile(context: { after(fn: () => Promise<void>): void }) {
  const home = await mkdtemp(join(tmpdir(), 'gyblos-paying-key-'));
  context.after(() => rm(home, { recursive: true, force: true }));
  const buyerHome = join(home, 'gyblos-desktop');
  const payer = await setupBuyer(buyerHome, DEVNET_USDC);
  const keyFile = join(buyerHome, 'buyer', 'buyer.json');
  const key = await readFile(keyFile, 'utf8');
  return {
    home,
    root: join(home, 'gyblos-wallet'),
    buyerHome,
    payer,
    keyFile,
    key,
  };
}
function open(
  root: string,
  buyerHome: string,
  protection = disposableProtection(),
  dialogs: {
    approve(): Promise<boolean>;
    save(): Promise<string | null>;
    select(): Promise<string | null>;
  } = {
    approve: async () => true,
    save: async () => null,
    select: async () => null,
  },
) {
  return createDesktopWalletSession(
    root,
    protection,
    dialogs,
    new AbortController().signal,
    async () => true,
    { buyer: { GYBLOS_HOME: buyerHome } },
  );
}
async function missing(path: string) {
  await assert.rejects(access(path), { code: 'ENOENT' });
}
async function payingKey(session: ReturnType<typeof open>, address: string) {
  const key = await session.payingKey(address);
  assert.ok(key);
  assert.equal((await createKeyPairSignerFromBytes(key)).address, address);
  return [...key];
}

async function select(session: ReturnType<typeof open>, address: string) {
  assert.equal(
    await session.run({ action: WALLET_SETTINGS_ACTION.SELECT, address }),
    WALLET_SETTINGS_RESULT.SELECTED,
  );
}

void test('unlocking moves a plaintext buyer key into the protected wallets, keeps it paying and deletes the file', async (context) => {
  const { root, buyerHome, payer, keyFile, key } = await profile(context);
  const session = open(root, buyerHome);
  assert.equal(await session.payingKey(payer), null);
  const collection = await session.activate();
  assert.equal(collection.wallet.status, WALLET_STATUS.READY);
  assert.equal(collection.wallet.address, payer);
  assert.equal(collection.wallets.length, 2);
  await missing(keyFile);
  assert.deepEqual(await payingKey(session, payer), JSON.parse(key));
});

void test('the verified backup recovers the key that pays', async (context) => {
  const { home, root, buyerHome } = await profile(context);
  const path = join(home, 'backup.json');
  const session = open(root, buyerHome, disposableProtection(), {
    approve: async () => true,
    save: async () => path,
    select: async () => path,
  });
  const active = (await session.activate()).wallet.address;
  assert.ok(active);
  await payingKey(session, active);
  for (const action of [BACKUP_ACTION.CREATE, BACKUP_ACTION.VERIFY])
    assert.notEqual(
      await session.backup({
        action,
        password: TEST_BACKUP_PASSWORD,
        address: active,
      }),
      BACKUP_RESULT.FAILED,
    );
  assert.equal((await session.collection()).wallet.backupVerified, true);
  const recovered = await createBackupCodec().recover(
    await readFile(path),
    TEST_BACKUP_PASSWORD,
  );
  assert.equal(recovered.address, active);
});

void test('an existing protected wallet gains the buyer key, which stays the paying wallet', async (context) => {
  const { root, buyerHome, payer, keyFile, key } = await profile(context);
  const protection = disposableProtection();
  const original = await createWalletService(root, protection).summary();
  assert.ok(original.address);
  assert.notEqual(original.address, payer);
  const session = open(root, buyerHome, protection);
  const collection = await session.activate();
  assert.equal(collection.wallet.address, payer);
  assert.deepEqual(
    collection.wallets.map((wallet) => wallet.address).sort(),
    [original.address, payer].sort(),
  );
  await missing(keyFile);
  assert.deepEqual(await payingKey(session, payer), JSON.parse(key));
  await select(session, original.address);
  await payingKey(session, original.address);
});

void test('a buyer key the buyer does not pay from leaves the selection alone', async (context) => {
  const { root, buyerHome, payer, keyFile } = await profile(context);
  const protection = disposableProtection();
  const original = await createWalletService(root, protection).summary();
  assert.ok(original.address);
  const rolePath = join(buyerHome, 'buyer', 'role.json');
  const role = JSON.parse(await readFile(rolePath, 'utf8')) as {
    buyer: string;
  };
  await writeFile(
    rolePath,
    JSON.stringify({ ...role, buyer: original.address }),
  );
  const collection = await open(root, buyerHome, protection).activate();
  assert.equal(collection.wallet.address, original.address);
  assert.deepEqual(
    collection.wallets.map((wallet) => wallet.address).sort(),
    [original.address, payer].sort(),
  );
  await missing(keyFile);
});

void test('a moved key that already has payment records becomes the active wallet', async (context) => {
  const { root, buyerHome, payer, keyFile } = await profile(context);
  await writeFile(
    buyerApiKeyPathsIn({ GYBLOS_HOME: buyerHome }).state,
    '{"synthetic":"ledger"}',
  );
  const collection = await open(root, buyerHome).activate();
  assert.equal(collection.wallet.status, WALLET_STATUS.READY);
  assert.equal(collection.wallet.address, payer);
  assert.equal(collection.wallets.length, 2);
  await missing(keyFile);
});

void test('a failed move keeps the plaintext key and a retry completes it', async (context) => {
  const { root, buyerHome, payer, keyFile, key } = await profile(context);
  const protection = disposableProtection();
  const encrypt = protection.encrypt;
  let fail = true;
  protection.encrypt = async (value) => {
    if (fail) throw new Error('Synthetic secure storage failure.');
    return encrypt(value);
  };
  const session = open(root, buyerHome, protection);
  const failed = await session.activate();
  assert.equal(failed.wallet.status, WALLET_STATUS.UNAVAILABLE);
  assert.equal(await readFile(keyFile, 'utf8'), key);
  fail = false;
  const retried = await session.activate();
  assert.equal(retried.wallet.status, WALLET_STATUS.READY);
  assert.ok(retried.wallets.some((wallet) => wallet.address === payer));
  await missing(keyFile);
});

function selects(value: string, address: string) {
  try {
    const parsed: unknown = JSON.parse(value);
    return (
      !!parsed &&
      typeof parsed === 'object' &&
      Object.keys(parsed).sort().join(',') === 'address,mac,version' &&
      'address' in parsed &&
      parsed.address === address
    );
  } catch {
    return false;
  }
}
void test('a moved key that cannot become active keeps the plaintext key for the next unlock', async (context) => {
  const { root, buyerHome, payer, keyFile, key } = await profile(context);
  const protection = disposableProtection();
  const original = await createWalletService(root, protection).summary();
  const encrypt = protection.encrypt;
  let fail = true;
  protection.encrypt = async (value) => {
    if (fail && selects(value, payer))
      throw new Error('Synthetic secure storage failure.');
    return encrypt(value);
  };
  const failed = await open(root, buyerHome, protection).activate();
  assert.equal(failed.wallet.address, original.address);
  assert.equal(await readFile(keyFile, 'utf8'), key);
  fail = false;
  const retried = await open(root, buyerHome, protection).activate();
  assert.equal(retried.wallet.address, payer);
  await missing(keyFile);
});

void test('a buyer role that cannot be read keeps the plaintext key for the next unlock', async (context) => {
  const { root, buyerHome, payer, keyFile, key } = await profile(context);
  const rolePath = join(buyerHome, 'buyer', 'role.json');
  const role = await readFile(rolePath, 'utf8');
  await writeFile(rolePath, '{');
  const protection = disposableProtection();
  const failed = await open(root, buyerHome, protection).activate();
  assert.notEqual(failed.wallet.address, payer);
  assert.equal(await readFile(keyFile, 'utf8'), key);
  await writeFile(rolePath, role);
  const retried = await open(root, buyerHome, protection).activate();
  assert.equal(retried.wallet.address, payer);
  await missing(keyFile);
});

void test('a buyer key that cannot be read stays in place and never hides the wallet', async (context) => {
  const { root, buyerHome, payer, keyFile } = await profile(context);
  await writeFile(keyFile, '[1,2,3]');
  const protection = disposableProtection();
  const session = open(root, buyerHome, protection);
  const first = await session.activate();
  assert.equal(first.wallet.status, WALLET_STATUS.READY);
  assert.notEqual(first.wallet.address, payer);
  assert.equal(await readFile(keyFile, 'utf8'), '[1,2,3]');
  const again = await open(root, buyerHome, protection).activate();
  assert.equal(again.wallet.status, WALLET_STATUS.READY);
  assert.equal(again.wallet.address, first.wallet.address);
  assert.equal(await readFile(keyFile, 'utf8'), '[1,2,3]');
});

void test('an interrupted wallet still reports recovery when a buyer key is waiting', async (context) => {
  const { root, buyerHome, keyFile, key } = await profile(context);
  const directory = join(root, WALLET.DIRECTORY);
  await mkdir(directory, { recursive: true, mode: WALLET.PRIVATE_DIRECTORY });
  await writeFile(join(directory, WALLET.STAGING), 'synthetic-interrupted');
  const collection = await open(root, buyerHome).activate();
  assert.equal(collection.wallet.status, WALLET_STATUS.RECOVERY_REQUIRED);
  assert.equal(await readFile(keyFile, 'utf8'), key);
});

void test('an empty wallet marker left by a failed setup is replaced on the next unlock', async (context) => {
  const home = await mkdtemp(join(tmpdir(), 'gyblos-paying-marker-'));
  context.after(() => rm(home, { recursive: true, force: true }));
  const root = join(home, 'gyblos-wallet');
  await mkdir(join(root, WALLET.DIRECTORY), {
    recursive: true,
    mode: WALLET.PRIVATE_DIRECTORY,
  });
  const session = createDesktopWalletSession(
    root,
    disposableProtection(),
    {
      approve: async () => true,
      save: async () => null,
      select: async () => null,
    },
    new AbortController().signal,
    async () => true,
  );
  const collection = await session.activate();
  assert.equal(collection.wallet.status, WALLET_STATUS.READY);
  assert.ok(collection.wallet.address);
});

void test('a wallet action finishes only after the paying key reaches the buyer', async (context) => {
  const home = await mkdtemp(join(tmpdir(), 'gyblos-paying-order-'));
  context.after(() => rm(home, { recursive: true, force: true }));
  let release = () => {};
  let changes = 0;
  const session = createDesktopWalletSession(
    join(home, 'gyblos-wallet'),
    disposableProtection(),
    {
      approve: async () => true,
      save: async () => null,
      select: async () => null,
    },
    new AbortController().signal,
    async () => true,
    {
      changed: () => {
        changes++;
        return new Promise<void>((resolve) => {
          release = resolve;
        });
      },
    },
  );
  let finished = false;
  const activation = session.activate().then(() => {
    finished = true;
  });
  const deadline = Date.now() + 10_000;
  while (changes === 0 && Date.now() < deadline)
    await new Promise((resolve) => setTimeout(resolve, 5));
  assert.equal(changes, 1);
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(finished, false);
  release();
  await activation;
  assert.equal(finished, true);
});

void test('first restore protects the legacy payer and keeps the restored wallet selected after reopening', async (context) => {
  const { home, root, buyerHome, payer, keyFile } = await profile(context);
  const protection = disposableProtection();
  const imported = disposableIdentity();
  const path = join(home, 'restore.json');
  await writeFile(
    path,
    await createBackupCodec().seal(imported.secret, TEST_BACKUP_PASSWORD),
  );
  const session = open(root, buyerHome, protection, {
    approve: async () => true,
    save: async () => null,
    select: async () => path,
  });
  assert.equal(await session.chooseRecovery(), 'restore.json');
  assert.equal(
    await session.run({
      action: WALLET_SETTINGS_ACTION.RESTORE,
      password: TEST_BACKUP_PASSWORD,
    }),
    WALLET_SETTINGS_RESULT.RESTORED,
  );
  await missing(keyFile);
  for (const view of [
    await session.collection(),
    await open(root, buyerHome, protection).activate(),
  ]) {
    assert.equal(view.wallet.address, imported.address);
    assert.deepEqual(
      view.wallets.map((item) => item.address).sort(),
      [payer, imported.address].sort(),
    );
  }
});
