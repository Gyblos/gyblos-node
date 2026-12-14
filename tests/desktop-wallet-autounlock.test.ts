import assert from 'node:assert/strict';
import {
  access,
  chmod,
  mkdir,
  mkdtemp,
  readFile,
  rm,
  writeFile,
} from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';

import {
  createKeyPairSignerFromPrivateKeyBytes,
  getAddressEncoder,
} from '@solana/kit';

import {
  createWalletService,
  WALLET,
  WALLET_STATUS,
} from '@gyblos/desktop/wallet';
import {
  WALLET_DIAGNOSTIC_CODES,
  WALLET_DIAGNOSTIC_PHASES,
} from '@gyblos/desktop/wallet-constants';
import { createDesktopWalletSession } from '@gyblos/desktop/wallet-session';

import { disposableProtection } from './support/portable-backup-fixture';

interface Calls {
  explain: number;
  dialogs: number;
  available: number;
  encrypt: number;
  decrypt: number;
}

function idle(): Calls {
  return { explain: 0, dialogs: 0, available: 0, encrypt: 0, decrypt: 0 };
}

async function fixture(context: { after(fn: () => Promise<void>): void }) {
  const home = await mkdtemp(join(tmpdir(), 'gyblos-wallet-autounlock-'));
  context.after(() => rm(home, { recursive: true, force: true }));
  const root = join(home, 'wallet');
  const base = disposableProtection();
  const state = {
    available: true,
    denied: false,
    approve: false,
    gate: undefined as Promise<void> | undefined,
  };
  const calls = idle();
  const protection = {
    provider: base.provider,
    available: async () => {
      calls.available += 1;
      return state.available;
    },
    encrypt: async (value: string) => {
      calls.encrypt += 1;
      return base.encrypt(value);
    },
    decrypt: async (value: Buffer) => {
      calls.decrypt += 1;
      await state.gate;
      if (state.denied) throw new Error('synthetic denial');
      return base.decrypt(value);
    },
  };
  const controller = new AbortController();
  const dialogs = {
    approve: async () => {
      calls.dialogs += 1;
      return false;
    },
    save: async () => null,
    select: async () => null,
  };
  const reports: string[] = [];
  const open = (paying?: Parameters<typeof createDesktopWalletSession>[5]) =>
    createDesktopWalletSession(
      root,
      protection,
      dialogs,
      controller.signal,
      async () => {
        calls.explain += 1;
        return state.approve;
      },
      paying,
      (phase, code) => {
        reports.push(`${phase}:${code}`);
      },
    );
  return {
    root,
    base,
    calls,
    state,
    dialogs,
    controller,
    protection,
    open,
    reports,
  };
}

async function legacyBuyerKeyFile(context: {
  after(fn: () => Promise<void>): void;
}) {
  const directory = await mkdtemp(join(tmpdir(), 'gyblos-legacy-buyer-'));
  context.after(() => rm(directory, { recursive: true, force: true }));
  const environment = { GYBLOS_HOME: join(directory, 'home') };
  const seed = new Uint8Array(32).fill(9);
  const signer = await createKeyPairSignerFromPrivateKeyBytes(seed);
  const bytes = [...seed, ...getAddressEncoder().encode(signer.address)];
  const keyFile = join(environment.GYBLOS_HOME, 'buyer', 'buyer.json');
  await mkdir(join(environment.GYBLOS_HOME, 'buyer'), { recursive: true });
  await writeFile(keyFile, JSON.stringify(bytes));
  return { environment, keyFile };
}

void test('an existing protected wallet unlocks at startup without the explanation or any approval', async (context) => {
  const f = await fixture(context);
  const existing = await createWalletService(f.root, f.base).summary();
  const record = join(f.root, WALLET.DIRECTORY, WALLET.RECORD);
  const bytes = await readFile(record);
  const session = f.open();
  const unlocked = await session.unlockExisting();
  assert.equal(unlocked.wallet.status, WALLET_STATUS.READY);
  assert.equal(unlocked.wallet.address, existing.address);
  assert.equal(unlocked.wallet.backupVerified, false);
  assert.equal(unlocked.wallet.fundingEnabled, false);
  assert.equal(f.calls.explain, 0);
  assert.equal(f.calls.dialogs, 0);
  assert.equal(f.calls.encrypt, 0);
  assert.ok(f.calls.decrypt >= 1);
  assert.deepEqual(await readFile(record), bytes);
});

void test('startup with no wallet changes nothing and never consults OS storage', async (context) => {
  const f = await fixture(context);
  const session = f.open();
  const result = await session.unlockExisting();
  assert.equal(result.wallet.status, WALLET_STATUS.LOCKED);
  assert.deepEqual(f.calls, idle());
  await assert.rejects(access(f.root), { code: 'ENOENT' });
  assert.equal(
    (await session.collection()).wallet.status,
    WALLET_STATUS.LOCKED,
  );
});

void test('an interrupted or empty wallet directory is left for the explicit action', async (context) => {
  for (const leftover of [undefined, WALLET.STAGING]) {
    const f = await fixture(context);
    const directory = join(f.root, WALLET.DIRECTORY);
    await mkdir(directory, { recursive: true, mode: WALLET.PRIVATE_DIRECTORY });
    if (leftover)
      await writeFile(
        join(directory, leftover),
        'synthetic-interrupted-marker',
      );
    const result = await f.open().unlockExisting();
    assert.equal(result.wallet.status, WALLET_STATUS.LOCKED);
    assert.deepEqual(f.calls, idle());
    await access(directory);
    await assert.rejects(access(join(directory, WALLET.RECORD)), {
      code: 'ENOENT',
    });
    if (leftover)
      assert.equal(
        await readFile(join(directory, leftover), 'utf8'),
        'synthetic-interrupted-marker',
      );
  }
});

void test('a denied OS prompt stays locked, is never retried automatically, and the manual unlock still asks', async (context) => {
  const f = await fixture(context);
  const existing = await createWalletService(f.root, f.base).summary();
  f.state.denied = true;
  const session = f.open();
  const denied = await session.unlockExisting();
  assert.equal(denied.wallet.status, WALLET_STATUS.LOCKED);
  assert.equal(denied.wallet.address, null);
  assert.equal(f.calls.decrypt, 1);
  await Promise.all(Array.from({ length: 5 }, () => session.collection()));
  await session.unlockExisting();
  assert.equal(f.calls.decrypt, 1);
  assert.equal(f.calls.explain, 0);
  f.state.denied = false;
  f.state.approve = true;
  const manual = await session.activate();
  assert.equal(f.calls.explain, 1);
  assert.equal(manual.wallet.status, WALLET_STATUS.READY);
  assert.equal(manual.wallet.address, existing.address);
});

void test('unavailable secure storage at startup keeps an existing wallet locked without decrypting', async (context) => {
  const f = await fixture(context);
  await createWalletService(f.root, f.base).summary();
  f.state.available = false;
  const result = await f.open().unlockExisting();
  assert.equal(result.wallet.status, WALLET_STATUS.LOCKED);
  assert.equal(f.calls.available, 1);
  assert.equal(f.calls.decrypt, 0);
  assert.equal(f.calls.explain, 0);
});

void test('an activation that overlaps the startup unlock shares its single OS attempt', async (context) => {
  const f = await fixture(context);
  const existing = await createWalletService(f.root, f.base).summary();
  let release: () => void = () => {};
  f.state.gate = new Promise<void>((resolve) => {
    release = resolve;
  });
  const session = f.open();
  const startup = session.unlockExisting();
  const overlapping = session.activate();
  await new Promise((resolve) => setImmediate(resolve));
  release();
  const [first, second] = await Promise.all([startup, overlapping]);
  assert.equal(first.wallet.status, WALLET_STATUS.READY);
  assert.equal(second.wallet.status, WALLET_STATUS.READY);
  assert.equal(first.wallet.address, existing.address);
  assert.equal(f.calls.explain, 0);
  assert.equal(f.calls.decrypt, 1);
});

void test('an explicit activation that overlaps a denied startup unlock still asks for the explanation', async (context) => {
  const f = await fixture(context);
  await createWalletService(f.root, f.base).summary();
  let release: () => void = () => {};
  f.state.gate = new Promise<void>((resolve) => {
    release = resolve;
  });
  f.state.denied = true;
  f.state.approve = true;
  const session = f.open();
  const startup = session.unlockExisting();
  const click = session.activate();
  await new Promise((resolve) => setImmediate(resolve));
  release();
  const [first, second] = await Promise.all([startup, click]);
  assert.equal(first.wallet.status, WALLET_STATUS.LOCKED);
  assert.equal(f.calls.explain, 1);
  assert.equal(f.calls.decrypt, 2);
  assert.equal(second.wallet.status, WALLET_STATUS.RECOVERY_REQUIRED);
});

void test('a plaintext buyer key from an earlier version keeps startup locked and leaves both files untouched', async (context) => {
  const f = await fixture(context);
  await createWalletService(f.root, f.base).summary();
  const legacy = await legacyBuyerKeyFile(context);
  const record = join(f.root, WALLET.DIRECTORY, WALLET.RECORD);
  const recordBytes = await readFile(record);
  const keyBytes = await readFile(legacy.keyFile);
  const result = await f.open({ buyer: legacy.environment }).unlockExisting();
  assert.equal(result.wallet.status, WALLET_STATUS.LOCKED);
  assert.equal(f.calls.decrypt, 0);
  assert.equal(f.calls.explain, 0);
  assert.deepEqual(await readFile(record), recordBytes);
  assert.deepEqual(await readFile(legacy.keyFile), keyBytes);
});

void test('the unlocked state is published to listeners', async (context) => {
  const f = await fixture(context);
  await createWalletService(f.root, f.base).summary();
  const published: string[] = [];
  const session = f.open({
    changed: async () => {
      published.push((await session.summary()).status);
    },
  });
  await session.unlockExisting();
  assert.deepEqual(published, [WALLET_STATUS.READY]);
});

void test('a successful startup unlock records no diagnostic', async (context) => {
  const f = await fixture(context);
  await createWalletService(f.root, f.base).summary();
  await f.open().unlockExisting();
  assert.deepEqual(f.reports, []);
});

void test('a denied startup unlock records one content-free auto-unlock failure', async (context) => {
  const f = await fixture(context);
  await createWalletService(f.root, f.base).summary();
  f.state.denied = true;
  await f.open().unlockExisting();
  assert.deepEqual(f.reports, [
    `${WALLET_DIAGNOSTIC_PHASES.READ}:${WALLET_DIAGNOSTIC_CODES.AUTO_UNLOCK_FAILED}`,
  ]);
});

void test(
  'an unreadable legacy key file does not keep the wallet locked at startup',
  {
    skip:
      process.platform === 'win32'
        ? 'POSIX file modes'
        : process.getuid?.() === 0 && 'root reads files with mode 000',
  },
  async (context) => {
    const f = await fixture(context);
    await createWalletService(f.root, f.base).summary();
    const legacy = await legacyBuyerKeyFile(context);
    await chmod(legacy.keyFile, 0o000);
    const result = await f.open({ buyer: legacy.environment }).unlockExisting();
    assert.equal(result.wallet.status, WALLET_STATUS.READY);
    assert.equal(f.calls.decrypt, 1);
    await access(legacy.keyFile);
  },
);
