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

import { DEVNET_USDC } from '@gyblos/config';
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
async function payingAddress(session: ReturnType<typeof open>) {
  const paying = await session.payingKey();
  assert.ok(paying);
  const signer = await createKeyPairSignerFromBytes(paying.key);
  assert.equal(signer.address, paying.address);
  return paying;
}

void test('unlocking moves the funded buyer key into a new protected wallet and deletes the plaintext file', async (context) => {
  const { root, buyerHome, payer, keyFile, key } = await profile(context);
  const session = open(root, buyerHome);
  assert.equal(await session.payingKey(), null);
  const collection = await session.activate();
  assert.equal(collection.wallet.status, WALLET_STATUS.READY);
  assert.equal(collection.wallet.address, payer);
  assert.deepEqual(
    collection.wallets.map((wallet) => wallet.address),
    [payer],
  );
  await missing(keyFile);
  const paying = await payingAddress(session);
  assert.equal(paying.address, payer);
  assert.deepEqual([...paying.key], JSON.parse(key));
  const role = JSON.parse(
    await readFile(join(buyerHome, 'buyer', 'role.json'), 'utf8'),
  ) as { buyer: string };
  assert.equal(role.buyer, payer);
});

void test('the verified backup recovers the key that pays', async (context) => {
  const { home, root, buyerHome, payer } = await profile(context);
  const path = join(home, 'backup.json');
  const session = open(root, buyerHome, disposableProtection(), {
    approve: async () => true,
    save: async () => path,
    select: async () => path,
  });
  await session.activate();
  for (const action of [BACKUP_ACTION.CREATE, BACKUP_ACTION.VERIFY])
    assert.notEqual(
      await session.backup({
        action,
        password: TEST_BACKUP_PASSWORD,
        address: payer,
      }),
      BACKUP_RESULT.FAILED,
    );
  const wallet = (await session.collection()).wallet;
  assert.equal(wallet.address, payer);
  assert.equal(wallet.backupVerified, true);
  const recovered = await createBackupCodec().recover(
    await readFile(path),
    TEST_BACKUP_PASSWORD,
  );
  assert.equal(recovered.address, payer);
});

void test('an existing protected wallet keeps its selection and gains the buyer key', async (context) => {
  const { root, buyerHome, payer, keyFile, key } = await profile(context);
  const protection = disposableProtection();
  const original = await createWalletService(root, protection).summary();
  assert.ok(original.address);
  assert.notEqual(original.address, payer);
  const session = open(root, buyerHome, protection);
  const collection = await session.activate();
  assert.equal(collection.wallet.address, original.address);
  assert.deepEqual(
    collection.wallets.map((wallet) => wallet.address).sort(),
    [original.address, payer].sort(),
  );
  await missing(keyFile);
  assert.equal((await payingAddress(session)).address, original.address);
  assert.equal(
    await session.run({
      action: WALLET_SETTINGS_ACTION.SELECT,
      address: payer,
    }),
    WALLET_SETTINGS_RESULT.SELECTED,
  );
  const paying = await payingAddress(session);
  assert.equal(paying.address, payer);
  assert.deepEqual([...paying.key], JSON.parse(key));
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
  assert.equal(await session.payingKey(), null);
  fail = false;
  const retried = await session.activate();
  assert.equal(retried.wallet.status, WALLET_STATUS.READY);
  assert.equal(retried.wallet.address, payer);
  await missing(keyFile);
});

void test('an unreadable buyer key is kept and blocks no later retry', async (context) => {
  const { root, buyerHome, keyFile } = await profile(context);
  await writeFile(keyFile, '[1,2,3]');
  const session = open(root, buyerHome);
  assert.equal(
    (await session.activate()).wallet.status,
    WALLET_STATUS.UNAVAILABLE,
  );
  assert.equal(await readFile(keyFile, 'utf8'), '[1,2,3]');
  await missing(join(root, WALLET.DIRECTORY));
});

void test('an empty wallet marker left by a failed setup is replaced on the next unlock', async (context) => {
  const home = await mkdtemp(join(tmpdir(), 'gyblos-paying-marker-'));
  context.after(() => rm(home, { recursive: true, force: true }));
  const root = join(home, 'gyblos-wallet');
  await mkdir(join(root, WALLET.DIRECTORY), {
    recursive: true,
    mode: WALLET.PRIVATE_DIRECTORY,
  });
  const protection = disposableProtection();
  const session = createDesktopWalletSession(
    root,
    protection,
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
