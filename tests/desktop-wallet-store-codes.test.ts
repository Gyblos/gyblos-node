import assert from 'node:assert/strict';
import {
  createCipheriv,
  createDecipheriv,
  pbkdf2Sync,
  randomBytes,
} from 'node:crypto';
import {
  chmod,
  lstat,
  mkdir,
  mkdtemp,
  readFile,
  rename,
  rm,
  symlink,
  writeFile,
} from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';

import {
  createWalletService,
  discardUnpublishedWallet,
  prepareWalletProfile,
  WALLET,
  WALLET_PROVIDER,
  WALLET_STORE_ERROR,
  walletProtection,
  WalletStoreError,
  type SafeStoragePort,
  type WalletProtection,
} from '@gyblos/desktop/wallet';

const MESSAGES: Record<string, string> = {
  WALLET_STORE_STORAGE_INVALID: 'Invalid wallet storage.',
  WALLET_STORE_STORAGE_PERMISSIONS: 'Invalid wallet storage permissions.',
  WALLET_STORE_STORAGE_REPLACED: 'Invalid wallet storage.',
  WALLET_STORE_STORAGE_UNEXPECTED: 'Invalid wallet storage.',
  WALLET_STORE_RECORD_SIZE: 'Invalid wallet record size.',
  WALLET_STORE_RECORD_INVALID: 'Invalid protected wallet record.',
  WALLET_STORE_RECORD_ENCODING: 'Invalid wallet encoding.',
  WALLET_STORE_SECRET_INVALID: 'Invalid local wallet.',
  WALLET_STORE_PROFILE_INVALID: 'Invalid desktop profile.',
  WALLET_STORE_PROTECTION_UNAVAILABLE: 'Protected wallet storage unavailable.',
  WALLET_STORE_CIPHERTEXT_UNSUPPORTED:
    'Unsupported protected wallet ciphertext.',
  WALLET_STORE_CIPHERTEXT_WEAK: 'Weak protected wallet ciphertext.',
  WALLET_STORE_CIPHERTEXT_NOT_CURRENT:
    'Protected wallet key requires recovery.',
  WALLET_STORE_PROTECTION_VERIFICATION:
    'Wallet encryption verification failed.',
  WALLET_STORE_IDENTITY_MISMATCH: 'Wallet identity mismatch.',
};

function coded(code: string) {
  return (error: unknown) =>
    error instanceof WalletStoreError && error.code === code;
}

function cbc(key: Buffer, prefix: string, text: string) {
  const cipher = createCipheriv('aes-128-cbc', key, Buffer.alloc(16, 32));
  return Buffer.concat([
    Buffer.from(prefix),
    cipher.update(text, 'utf8'),
    cipher.final(),
  ]);
}

function legacyKey(password: string) {
  return pbkdf2Sync(password, 'saltysalt', 1, 16, 'sha1');
}

function port(prefix: string): SafeStoragePort {
  const key = randomBytes(16);
  const encrypt = (text: string) => cbc(key, prefix, text);
  const decrypt = (bytes: Buffer) => {
    const version = bytes.subarray(0, 3).toString();
    const candidates =
      version === 'v10' && prefix === 'v11'
        ? [legacyKey('peanuts')]
        : [key, legacyKey('')];
    for (const candidate of candidates) {
      try {
        const decipher = createDecipheriv(
          'aes-128-cbc',
          candidate,
          Buffer.alloc(16, 32),
        );
        return Buffer.concat([
          decipher.update(bytes.subarray(3)),
          decipher.final(),
        ]).toString('utf8');
      } catch {
        continue;
      }
    }
    throw new Error('Synthetic decrypt failed.');
  };
  return {
    isEncryptionAvailable: () => true,
    getSelectedStorageBackend: () => 'gnome_libsecret',
    isAsyncEncryptionAvailable: async () => true,
    encryptString: encrypt,
    decryptString: decrypt,
    encryptStringAsync: async (text) => encrypt(text),
    decryptStringAsync: async (bytes) => ({
      result: decrypt(bytes),
      shouldReEncrypt: false,
    }),
  };
}

async function fixture(context: { after(fn: () => Promise<void>): void }) {
  const parent = await mkdtemp(join(tmpdir(), 'gyblos-wallet-codes-'));
  context.after(() => rm(parent, { recursive: true, force: true }));
  const key = randomBytes(32);
  const protection: WalletProtection = {
    provider: WALLET_PROVIDER.MAC,
    available: async () => true,
    encrypt: async (text) => {
      const nonce = randomBytes(12);
      const cipher = createCipheriv('aes-256-gcm', key, nonce);
      const payload = Buffer.concat([
        cipher.update(text, 'utf8'),
        cipher.final(),
      ]);
      return Buffer.concat([nonce, cipher.getAuthTag(), payload]);
    },
    decrypt: async (bytes) => {
      const decipher = createDecipheriv(
        'aes-256-gcm',
        key,
        bytes.subarray(0, 12),
      );
      decipher.setAuthTag(bytes.subarray(12, 28));
      return Buffer.concat([
        decipher.update(bytes.subarray(28)),
        decipher.final(),
      ]).toString('utf8');
    },
  };
  const root = join(parent, 'profile');
  const summary = await createWalletService(root, protection).summary();
  return {
    parent,
    root,
    protection,
    summary,
    record: join(root, WALLET.DIRECTORY, WALLET.RECORD),
  };
}

void test('desktop wallet store catalog publishes one code per failure', () => {
  assert.deepEqual(
    Object.values(WALLET_STORE_ERROR).sort(),
    Object.keys(MESSAGES).sort(),
  );
  for (const code of Object.values(WALLET_STORE_ERROR)) {
    const error = new WalletStoreError(code);
    assert.equal(error.name, 'WalletStoreError');
    assert.equal(error.message, MESSAGES[code]);
  }
});

void test('desktop wallet store classifies a replaced claim directory', async (context) => {
  const { parent } = await fixture(context);
  const replaced = join(parent, 'replaced', WALLET.DIRECTORY);
  const held = join(parent, 'held', WALLET.DIRECTORY);
  await mkdir(replaced, { recursive: true, mode: WALLET.PRIVATE_DIRECTORY });
  await mkdir(join(parent, 'held'), { mode: WALLET.PRIVATE_DIRECTORY });
  const claim = await lstat(replaced);
  await rename(replaced, held);
  await mkdir(replaced, { mode: WALLET.PRIVATE_DIRECTORY });
  await assert.rejects(
    discardUnpublishedWallet(replaced, claim),
    coded(WALLET_STORE_ERROR.STORAGE_REPLACED),
  );
  const foreign = join(parent, 'foreign', WALLET.DIRECTORY);
  await mkdir(foreign, { recursive: true, mode: WALLET.PRIVATE_DIRECTORY });
  await writeFile(join(foreign, 'notes.txt'), 'synthetic', {
    mode: WALLET.PRIVATE_FILE,
  });
  await assert.rejects(
    discardUnpublishedWallet(foreign, await lstat(foreign)),
    coded(WALLET_STORE_ERROR.STORAGE_UNEXPECTED),
  );
  const plain = join(parent, 'plain');
  await writeFile(plain, 'synthetic', { mode: WALLET.PRIVATE_FILE });
  await assert.rejects(
    discardUnpublishedWallet(plain, await lstat(plain)),
    coded(WALLET_STORE_ERROR.STORAGE_INVALID),
  );
});

void test('desktop wallet store classifies record faults before reading a secret', async (context) => {
  const { root, protection, summary, record } = await fixture(context);
  const prepared = () =>
    createWalletService(root, protection, Promise.resolve(summary));
  if (process.platform !== 'win32') {
    await chmod(record, 0o644);
    await assert.rejects(
      prepared().withSecret(async () => true),
      coded(WALLET_STORE_ERROR.STORAGE_PERMISSIONS),
    );
    await chmod(record, 0o600);
  }
  await writeFile(record, '');
  await assert.rejects(
    prepared().withSecret(async () => true),
    coded(WALLET_STORE_ERROR.RECORD_SIZE),
  );
  await writeFile(record, 'x'.repeat(WALLET.MAX_RECORD_BYTES + 1), {
    mode: WALLET.PRIVATE_FILE,
  });
  await assert.rejects(
    prepared().withSecret(async () => true),
    coded(WALLET_STORE_ERROR.RECORD_SIZE),
  );
});

void test('desktop wallet store classifies record shape and encoding faults', async (context) => {
  const { root, protection, summary, record } = await fixture(context);
  const prepared = () =>
    createWalletService(root, protection, Promise.resolve(summary));
  const original: { ciphertext: string; provider: string } = JSON.parse(
    await readFile(record, 'utf8'),
  );
  for (const invalid of [
    { ...original, provider: WALLET_PROVIDER.WINDOWS },
    { ...original, ciphertext: 'AAAAA' },
  ]) {
    await writeFile(record, JSON.stringify(invalid), {
      mode: WALLET.PRIVATE_FILE,
    });
    await assert.rejects(
      prepared().withSecret(async () => true),
      coded(
        invalid.ciphertext === original.ciphertext
          ? WALLET_STORE_ERROR.RECORD_INVALID
          : WALLET_STORE_ERROR.RECORD_ENCODING,
      ),
    );
  }
});

void test('desktop wallet store classifies a secret that is not a wallet key', async (context) => {
  const { root, protection, summary } = await fixture(context);
  const garbling: WalletProtection = {
    ...protection,
    decrypt: async () => 'synthetic-not-a-key',
  };
  await assert.rejects(
    createWalletService(root, garbling, Promise.resolve(summary)).withSecret(
      async () => true,
    ),
    (error: unknown) =>
      coded(WALLET_STORE_ERROR.SECRET_INVALID)(error) &&
      (error as Error).message === 'Invalid local wallet.',
  );
});

void test('desktop wallet profile classifies a path it must not use', async (context) => {
  const parent = await mkdtemp(join(tmpdir(), 'gyblos-wallet-codes-'));
  context.after(() => rm(parent, { recursive: true, force: true }));
  const file = join(parent, 'not-a-profile');
  await writeFile(file, 'synthetic', { mode: WALLET.PRIVATE_FILE });
  assert.throws(
    () => prepareWalletProfile(file),
    coded(WALLET_STORE_ERROR.PROFILE_INVALID),
  );
  if (process.platform !== 'win32') {
    const target = join(parent, 'target');
    await mkdir(target, { mode: WALLET.PRIVATE_DIRECTORY });
    const linked = join(parent, 'linked-profile');
    await symlink(target, linked);
    assert.throws(
      () => prepareWalletProfile(linked),
      coded(WALLET_STORE_ERROR.PROFILE_INVALID),
    );
  }
});

void test('desktop wallet protection reports unavailability with a code', async () => {
  const storage = port('v11');
  storage.getSelectedStorageBackend = () => 'basic_text';
  const adapter = walletProtection('linux', storage)!;
  await assert.rejects(
    adapter.encrypt('synthetic'),
    coded(WALLET_STORE_ERROR.PROTECTION_UNAVAILABLE),
  );
  await assert.rejects(
    adapter.decrypt(cbc(randomBytes(16), 'v11', 'synthetic')),
    coded(WALLET_STORE_ERROR.PROTECTION_UNAVAILABLE),
  );
});

void test('desktop wallet protection classifies rejected ciphertext', async () => {
  const storage = port('v11');
  const adapter = walletProtection('linux', storage)!;
  await assert.rejects(
    adapter.decrypt(cbc(legacyKey('peanuts'), 'v10', 'synthetic')),
    coded(WALLET_STORE_ERROR.CIPHERTEXT_UNSUPPORTED),
  );
  const weak = (text: string) => cbc(legacyKey(''), 'v11', text);
  storage.encryptString = weak;
  await assert.rejects(
    walletProtection('linux', storage)!.encrypt('synthetic'),
    coded(WALLET_STORE_ERROR.CIPHERTEXT_WEAK),
  );
  const fresh = port('v11');
  const current = walletProtection('linux', fresh)!;
  const original = fresh.encryptString('synthetic');
  const rotated = randomBytes(16);
  fresh.encryptString = (text: string) => cbc(rotated, 'v11', text);
  await assert.rejects(
    current.decrypt(original),
    coded(WALLET_STORE_ERROR.CIPHERTEXT_NOT_CURRENT),
  );
});
