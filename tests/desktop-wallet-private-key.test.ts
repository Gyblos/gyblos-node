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
import { WALLET_PRIVATE_KEY } from '@gyblos/desktop/wallet-constants';
import { walletFailure } from '@gyblos/desktop/wallet-diagnostics';
import { createWalletHandlers } from '@gyblos/desktop/wallet-handlers';
import { parseWalletPrivateKeyReply } from '@gyblos/desktop/wallet-private-key';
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

function fakeSession(key: () => string | null) {
  let exports = 0;
  return {
    get exports() {
      return exports;
    },
    session: {
      summary: async () => ({
        status: WALLET_STATUS.READY,
        address: '11111111111111111111111111111111',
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
      hasStoredWallet: async () => {
        return true;
      },
      chooseRecovery: async () => {
        return null;
      },
      discardRecovery: () => {},
      activate: async () => {
        throw new Error('unused');
      },
      privateKey: async () => {
        exports++;
        return key();
      },
    },
  };
}
function bridge(
  session: ReturnType<typeof fakeSession>['session'],
  confirm: () => Promise<boolean>,
  frame: { current: unknown },
  writeText: (text: string) => void = () => {},
) {
  const contents = {};
  const handlers = createWalletHandlers(
    session,
    { contents, mainFrame: () => frame.current, destroyed: () => false },
    writeText,
    { ...hostActions, confirmPrivateKey: confirm },
  );
  return { handlers, event: { sender: contents, senderFrame: frame.current } };
}
const SHOWN = (key: string) => ({
  status: WALLET_PRIVATE_KEY.STATUS.SHOWN,
  key,
});
const CANCELLED = { status: WALLET_PRIVATE_KEY.STATUS.CANCELLED };
const FAILED = { status: WALLET_PRIVATE_KEY.STATUS.FAILED };

void test('the key bridge answers only the current main frame with no arguments', async () => {
  const frame = { current: {} as unknown };
  const fake = fakeSession(() => 'synthetic-key');
  let dialogs = 0;
  const { handlers, event } = bridge(
    fake.session,
    async () => {
      dialogs++;
      return true;
    },
    frame,
  );
  assert.deepEqual(
    await handlers.privateKey(
      { sender: {}, senderFrame: event.senderFrame },
      [],
    ),
    FAILED,
  );
  assert.deepEqual(
    await handlers.privateKey({ sender: event.sender, senderFrame: {} }, []),
    FAILED,
  );
  assert.deepEqual(await handlers.privateKey(event, ['extra']), FAILED);
  assert.equal(dialogs, 0);
  assert.equal(fake.exports, 0);
  assert.deepEqual(
    await handlers.privateKey(event, []),
    SHOWN('synthetic-key'),
  );
  fake.session.privateKey = async () => {
    frame.current = {};
    return 'synthetic-key';
  };
  assert.deepEqual(await handlers.privateKey(event, []), FAILED);
});

void test('the host confirmation gates every export: cancel returns no key, accept returns it', async () => {
  const frame = { current: {} as unknown };
  const fake = fakeSession(() => 'synthetic-key');
  const answers = [false, true, true];
  let dialogs = 0;
  const { handlers, event } = bridge(
    fake.session,
    async () => answers[dialogs++] ?? false,
    frame,
  );
  assert.deepEqual(await handlers.privateKey(event, []), CANCELLED);
  assert.equal(fake.exports, 0);
  assert.deepEqual(
    await handlers.privateKey(event, []),
    SHOWN('synthetic-key'),
  );
  assert.deepEqual(
    await handlers.privateKey(event, []),
    SHOWN('synthetic-key'),
  );
  assert.equal(dialogs, 3);
  const swapped = bridge(
    fake.session,
    async () => {
      frame.current = {};
      return true;
    },
    frame,
  );
  assert.deepEqual(
    await swapped.handlers.privateKey(swapped.event, []),
    FAILED,
  );
  const smoke = createWalletHandlers(
    null,
    { contents: {}, mainFrame: () => frame.current, destroyed: () => false },
    () => {},
    { ...hostActions, confirmPrivateKey: async () => true },
  );
  assert.deepEqual(await smoke.privateKey(event, []), FAILED);
});

void test('the preload accepts only a shown base58 64-byte key or a fixed status', () => {
  const key = getBase58Decoder().decode(
    new Uint8Array(KEY_LIMITS.keyPairBytes).fill(7),
  );
  assert.deepEqual(parseWalletPrivateKeyReply(SHOWN(key)), SHOWN(key));
  assert.deepEqual(parseWalletPrivateKeyReply(CANCELLED), CANCELLED);
  for (const value of [
    null,
    42,
    key,
    { status: 'shown' },
    SHOWN(key + '0'),
    SHOWN(getBase58Decoder().decode(new Uint8Array(32).fill(7))),
    { ...SHOWN(key), extra: true },
    { status: 'other' },
  ])
    assert.deepEqual(parseWalletPrivateKeyReply(value), FAILED);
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

void test('Copy writes on the host only the key this frame already holds', async () => {
  const frame = { current: {} as unknown };
  let key: string | null = 'synthetic-key';
  const written: string[] = [];
  let failWrite = false;
  let dialogs = 0;
  const fake = fakeSession(() => key);
  const { handlers, event } = bridge(
    fake.session,
    async () => {
      dialogs++;
      return true;
    },
    frame,
    (text) => {
      if (failWrite) throw new Error('clipboard unavailable');
      written.push(text);
    },
  );
  assert.equal(await handlers.copyPrivateKey(event, []), false);
  assert.equal(await handlers.copyPrivateKey(event, ['other-key']), false);
  assert.equal(
    await handlers.copyPrivateKey({ sender: event.sender, senderFrame: {} }, [
      'synthetic-key',
    ]),
    false,
  );
  assert.deepEqual(written, []);
  assert.equal(await handlers.copyPrivateKey(event, ['synthetic-key']), true);
  assert.deepEqual(written, ['synthetic-key']);
  assert.equal(dialogs, 0);
  failWrite = true;
  assert.equal(await handlers.copyPrivateKey(event, ['synthetic-key']), false);
  failWrite = false;
  key = null;
  assert.equal(await handlers.copyPrivateKey(event, ['synthetic-key']), false);
  assert.deepEqual(written, ['synthetic-key']);
});

void test('the native confirmation and the app share one warning', () => {
  assert.equal(WALLET_PRIVATE_KEY.CONFIRM_TITLE, 'Show private key?');
  assert.equal(
    WALLET_PRIVATE_KEY.WARNING,
    'Anyone with this key can take all the money in this wallet. Gyblos never asks for it.',
  );
  assert.equal(WALLET_PRIVATE_KEY.ACCEPT, 'Show key');
  assert.equal(WALLET_PRIVATE_KEY.CANCEL, 'Cancel');
});
