import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';

import {
  createKeyPairSignerFromBytes,
  getBase58Decoder,
  getBase58Encoder,
} from '@solana/kit';

import { KEY_LIMITS } from '@gyblos/config';
import { WALLET_STATUS } from '@gyblos/desktop/wallet';
import { walletFailure } from '@gyblos/desktop/wallet-diagnostics';
import { createWalletHandlers } from '@gyblos/desktop/wallet-handlers';
import { parseWalletPrivateKey } from '@gyblos/desktop/wallet-private-key';
import { createDesktopWalletSession } from '@gyblos/desktop/wallet-session';
import type { DiagnosticRecord } from '@gyblos/runtime/diagnostics';

import { disposableProtection } from './support/portable-backup-fixture';

const dialogs = {
  approve: async () => true,
  save: async () => null,
  select: async () => null,
};
const hostActions = {
  location: async () => ({ folder: 'Documents', saved: null }),
  guide: async () => {},
};

async function walletRoot(context: { after(fn: () => Promise<void>): void }) {
  const home = await mkdtemp(join(tmpdir(), 'gyblos-private-key-'));
  context.after(() => rm(home, { recursive: true, force: true }));
  return join(home, 'gyblos-wallet');
}

void test('the exported key is base58 of 64 bytes whose public half is the wallet address', async (context) => {
  const session = createDesktopWalletSession(
    await walletRoot(context),
    disposableProtection(),
    dialogs,
    new AbortController().signal,
    async () => true,
  );
  const { wallet } = await session.activate();
  assert.equal(wallet.status, WALLET_STATUS.READY);
  const key = await session.privateKey();
  assert.ok(key);
  assert.equal(parseWalletPrivateKey(key), key);
  const bytes = getBase58Encoder().encode(key);
  assert.equal(bytes.length, KEY_LIMITS.keyPairBytes);
  assert.equal(
    getBase58Decoder().decode(bytes.subarray(KEY_LIMITS.keyPairBytes / 2)),
    wallet.address,
  );
  assert.equal(
    (await createKeyPairSignerFromBytes(Uint8Array.from(bytes))).address,
    wallet.address,
  );
});

void test('a locked wallet refuses to export its key', async (context) => {
  let approvals = 0;
  const session = createDesktopWalletSession(
    await walletRoot(context),
    disposableProtection(),
    dialogs,
    new AbortController().signal,
    async () => {
      approvals++;
      return true;
    },
  );
  assert.equal((await session.summary()).status, WALLET_STATUS.LOCKED);
  assert.equal(await session.privateKey(), null);
  assert.equal(approvals, 0);
  assert.equal((await session.summary()).status, WALLET_STATUS.LOCKED);
});

void test('the key bridge answers only the current main frame with no arguments', async () => {
  const contents = {};
  const frame = {};
  let calls = 0;
  let current: unknown = frame;
  let closed = false;
  const session = {
    summary: async () => ({
      status: WALLET_STATUS.READY,
      address: null,
      backupVerified: false,
      fundingEnabled: false as const,
    }),
    collection: async () => {
      throw new Error('unused');
    },
    run: async () => {
      throw new Error('unused');
    },
    backup: async () => {
      throw new Error('unused');
    },
    copy: async () => false,
    activate: async () => {
      throw new Error('unused');
    },
    privateKey: async () => {
      calls++;
      return 'synthetic-key';
    },
  };
  const handlers = createWalletHandlers(
    session,
    { contents, mainFrame: () => current, destroyed: () => closed },
    () => {},
    hostActions,
  );
  const event = { sender: contents, senderFrame: frame };
  assert.equal(
    await handlers.privateKey({ sender: {}, senderFrame: frame }, []),
    null,
  );
  assert.equal(
    await handlers.privateKey({ sender: contents, senderFrame: {} }, []),
    null,
  );
  assert.equal(await handlers.privateKey(event, ['extra']), null);
  assert.equal(calls, 0);
  assert.equal(await handlers.privateKey(event, []), 'synthetic-key');
  assert.equal(calls, 1);
  session.privateKey = async () => {
    calls++;
    current = {};
    return 'synthetic-key';
  };
  assert.equal(await handlers.privateKey(event, []), null);
  current = frame;
  closed = true;
  assert.equal(await handlers.privateKey(event, []), null);
  assert.equal(calls, 2);
  const smoke = createWalletHandlers(
    null,
    { contents, mainFrame: () => frame, destroyed: () => false },
    () => {},
    hostActions,
  );
  assert.equal(await smoke.privateKey(event, []), null);
});

void test('the preload accepts only a base58 64-byte key', () => {
  const key = getBase58Decoder().decode(
    new Uint8Array(KEY_LIMITS.keyPairBytes).fill(7),
  );
  assert.equal(parseWalletPrivateKey(key), key);
  for (const value of [
    null,
    42,
    '',
    key + '0',
    getBase58Decoder().decode(new Uint8Array(32).fill(7)),
    { key },
  ])
    assert.equal(parseWalletPrivateKey(value), null);
});

void test('exporting the key never reaches diagnostics or the console', async (context) => {
  const records: DiagnosticRecord[] = [];
  const output: string[] = [];
  for (const method of ['log', 'info', 'warn', 'error', 'debug'] as const)
    context.mock.method(console, method, (...values: unknown[]) => {
      output.push(values.map(String).join(' '));
    });
  const session = createDesktopWalletSession(
    await walletRoot(context),
    disposableProtection(),
    dialogs,
    new AbortController().signal,
    async () => true,
    {},
    walletFailure((record) => records.push(record)),
  );
  await session.activate();
  const key = await session.privateKey();
  assert.ok(key);
  assert.equal(JSON.stringify(records).includes(key), false);
  assert.equal(output.join('\n').includes(key), false);
  assert.equal(JSON.stringify(await session.collection()).includes(key), false);
});

void test('Copy writes the exported key on the host only for the current main frame', async () => {
  const contents = {};
  const frame = {};
  let current: unknown = frame;
  let key: string | null = 'synthetic-key';
  const written: string[] = [];
  let failWrite = false;
  const session = {
    summary: async () => {
      throw new Error('unused');
    },
    collection: async () => {
      throw new Error('unused');
    },
    run: async () => {
      throw new Error('unused');
    },
    backup: async () => {
      throw new Error('unused');
    },
    copy: async () => false,
    activate: async () => {
      throw new Error('unused');
    },
    privateKey: async () => key,
  };
  const handlers = createWalletHandlers(
    session,
    { contents, mainFrame: () => current, destroyed: () => false },
    (text) => {
      if (failWrite) throw new Error('clipboard unavailable');
      written.push(text);
    },
    hostActions,
  );
  const event = { sender: contents, senderFrame: frame };
  assert.equal(
    await handlers.copyPrivateKey({ sender: contents, senderFrame: {} }, []),
    false,
  );
  assert.equal(await handlers.copyPrivateKey(event, ['synthetic-key']), false);
  assert.deepEqual(written, []);
  assert.equal(await handlers.copyPrivateKey(event, []), true);
  assert.deepEqual(written, ['synthetic-key']);
  failWrite = true;
  assert.equal(await handlers.copyPrivateKey(event, []), false);
  failWrite = false;
  key = null;
  assert.equal(await handlers.copyPrivateKey(event, []), false);
  key = 'synthetic-key';
  session.privateKey = async () => {
    current = {};
    return key;
  };
  assert.equal(await handlers.copyPrivateKey(event, []), false);
  assert.deepEqual(written, ['synthetic-key']);
});
