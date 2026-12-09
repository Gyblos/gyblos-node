import assert from 'node:assert/strict';
import test from 'node:test';
import { setTimeout as delay } from 'node:timers/promises';

import {
  createSecretClipboard,
  secretClipboardItem,
} from '@gyblos/desktop/secret-clipboard';
import { createUsdcApiHandlers } from '@gyblos/desktop/usdc-api-handlers';
import {
  parseUsdcApiState,
  USDC_API_ACTION,
} from '@gyblos/desktop/usdc-api-model';
import { WALLET_STATUS } from '@gyblos/desktop/wallet';
import { createWalletHandlers } from '@gyblos/desktop/wallet-handlers';
import { createBuyerApiKeys } from '@gyblos/node/buyer-api-keys';
import type { BuyerApiPolicy } from '@gyblos/protocol/buyer-api';
import {
  BUYER_API_KEYS,
  BUYER_KEY_ACTION,
} from '@gyblos/protocol/buyer-api-keys';

const SECRET = 'synthetic-secret-value';
const ADDRESS = '11111111111111111111111111111111';

function boundedClipboard() {
  const state = {
    text: '',
    writes: [] as string[],
    clears: 0,
    timers: new Map<number, () => void>(),
    handles: 0,
  };
  const clipboard = createSecretClipboard(
    {
      write: async (text) => {
        state.writes.push(text);
        state.text = text;
      },
      readText: async () => state.text,
      clear: () => {
        state.clears++;
        state.text = '';
      },
    },
    {
      set(callback) {
        const handle = ++state.handles;
        state.timers.set(handle, callback);
        return handle;
      },
      cancel(handle) {
        state.timers.delete(handle as number);
      },
    },
  );
  const elapse = async () => {
    for (const [handle, callback] of [...state.timers]) {
      state.timers.delete(handle);
      callback();
    }
    await delay(0);
  };
  return { state, clipboard, elapse };
}

void test('a copied secret leaves the clipboard when the bounded interval elapses', async () => {
  const { state, clipboard, elapse } = boundedClipboard();
  assert.equal(await clipboard.write(SECRET), true);
  assert.deepEqual(state.writes, [SECRET]);
  assert.equal(state.text, SECRET);
  assert.equal(state.timers.size, 1);
  await elapse();
  assert.equal(state.clears, 1);
  assert.equal(state.text, '');
  assert.equal(state.timers.size, 0);
});

void test('closing the reveal clears a secret the clipboard still holds', async () => {
  const { state, clipboard, elapse } = boundedClipboard();
  assert.equal(await clipboard.write(SECRET), true);
  await clipboard.release();
  assert.equal(state.clears, 1);
  assert.equal(state.text, '');
  assert.equal(state.timers.size, 0);
  await elapse();
  assert.equal(state.clears, 1);
});

void test('a secret the user already replaced is never cleared for them', async () => {
  const { state, clipboard, elapse } = boundedClipboard();
  assert.equal(await clipboard.write(SECRET), true);
  state.text = 'synthetic-user-text';
  await elapse();
  assert.equal(state.clears, 0);
  assert.equal(state.text, 'synthetic-user-text');
  await clipboard.release();
  assert.equal(state.clears, 0);
  assert.equal(state.text, 'synthetic-user-text');
});

function walletBridge(writes: Array<{ text: string; secret: boolean }>) {
  const session = {
    summary: async () => ({
      status: WALLET_STATUS.READY,
      address: ADDRESS,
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
    copy: async (
      args: readonly unknown[],
      writeText: (text: string) => void,
    ) => {
      writeText(args[0] as string);
      return true;
    },
    activate: async () => {
      throw new Error('unused');
    },
    privateKey: async () => SECRET,
  };
  const frame = {};
  const contents = {};
  const handlers = createWalletHandlers(
    session,
    { contents, mainFrame: () => frame, destroyed: () => false },
    (text, secret) => writes.push({ text, secret: secret === true }),
    {
      location: async () => ({ folder: 'Documents', saved: null }),
      guide: async () => {},
      confirmPrivateKey: async () => true,
    },
  );
  return { handlers, event: { sender: contents, senderFrame: frame } };
}

void test('the private key copy is a secret and the public address copy is not', async () => {
  const writes: Array<{ text: string; secret: boolean }> = [];
  const { handlers, event } = walletBridge(writes);
  assert.equal(await handlers.copy(event, [ADDRESS]), true);
  assert.equal(await handlers.copyPrivateKey(event, [SECRET]), true);
  assert.deepEqual(writes, [
    { text: ADDRESS, secret: false },
    { text: SECRET, secret: true },
  ]);
});

void test('an API key copy is a secret while the URL and example copies are not', async () => {
  const scope = {
    network: 'synthetic',
    mint: '1'.repeat(32),
    payer: '2'.repeat(32),
  };
  const keys = await createBuyerApiKeys({
    files: { read: async () => undefined, write: async () => {} },
    scope,
  });
  const policy: BuyerApiPolicy = {
    version: 1,
    policyId: '00000000-0000-4000-8000-000000000001',
    model: 'synthetic-model',
    maxTokens: 128,
    maxAtomic: '1000',
    ...scope,
  };
  const contents = {};
  const frame = {};
  const copies: Array<{ value: string; secret: boolean }> = [];
  const host = createUsdcApiHandlers(
    {
      policy: () => policy,
      manageApiKeys: async (command) => {
        const created =
          command?.action === BUYER_KEY_ACTION.CREATE
            ? await keys.create(command.name, command.limitAtomic)
            : undefined;
        return {
          snapshot: await keys.snapshot(),
          created,
          url: 'http://127.0.0.1:8000/v1',
          model: policy.model,
        };
      },
    },
    { contents, mainFrame: () => frame, destroyed: () => false },
    (value, secret) => copies.push({ value, secret: secret === true }),
  );
  const event = { sender: contents, senderFrame: frame };
  try {
    const created = parseUsdcApiState(
      await host.run(event, [
        {
          action: USDC_API_ACTION.CREATE,
          policyId: policy.policyId,
          name: 'Coding tools',
          limitAtomic: '100',
        },
      ]),
    );
    const id = created.copyable[0];
    assert.ok(id);
    await host.run(event, [
      { action: USDC_API_ACTION.COPY_KEY, policyId: policy.policyId, id },
    ]);
    await host.run(event, [
      { action: USDC_API_ACTION.COPY_URL, policyId: policy.policyId, id },
    ]);
    await host.run(event, [
      { action: USDC_API_ACTION.COPY_EXAMPLE, policyId: policy.policyId, id },
    ]);
    assert.equal(copies.length, 3);
    assert.match(copies[0]!.value, BUYER_API_KEYS.TOKEN_PATTERN);
    assert.deepEqual(
      copies.map((copy) => copy.secret),
      [true, false, false],
    );
  } finally {
    host.close();
    await keys.close();
  }
});

void test('a release that arrives while the secret write is landing still clears it', async () => {
  const state = {
    text: '',
    clears: 0,
    timers: new Map<number, () => void>(),
    handles: 0,
  };
  let land = () => {};
  const clipboard = createSecretClipboard(
    {
      write: (text) =>
        new Promise<void>((resolve) => {
          land = () => {
            state.text = text;
            resolve();
          };
        }),
      readText: async () => state.text,
      clear: () => {
        state.clears++;
        state.text = '';
      },
    },
    {
      set(callback) {
        const handle = ++state.handles;
        state.timers.set(handle, callback);
        return handle;
      },
      cancel(handle) {
        state.timers.delete(handle as number);
      },
    },
  );
  const writing = clipboard.write(SECRET);
  const releasing = clipboard.release();
  await delay(0);
  land();
  assert.equal(await writing, true);
  await releasing;
  assert.equal(state.clears, 1);
  assert.equal(state.text, '');
});

void test('a failed secret write keeps the timer of the secret already on the clipboard', async () => {
  const state = {
    text: '',
    clears: 0,
    timers: new Map<number, () => void>(),
    handles: 0,
    fail: false,
  };
  const clipboard = createSecretClipboard(
    {
      write: async (text) => {
        if (state.fail) throw new Error('clipboard unavailable');
        state.text = text;
      },
      readText: async () => state.text,
      clear: () => {
        state.clears++;
        state.text = '';
      },
    },
    {
      set(callback) {
        const handle = ++state.handles;
        state.timers.set(handle, callback);
        return handle;
      },
      cancel(handle) {
        state.timers.delete(handle as number);
      },
    },
  );
  assert.equal(await clipboard.write(SECRET), true);
  state.fail = true;
  assert.equal(await clipboard.write('synthetic-second-secret'), false);
  assert.equal(state.timers.size, 1);
  for (const [handle, callback] of [...state.timers]) {
    state.timers.delete(handle);
    callback();
  }
  await delay(0);
  assert.equal(state.clears, 1);
  assert.equal(state.text, '');
});

void test('the Windows item carries the plain text plus three excluded DWORD formats', () => {
  const item = secretClipboardItem(SECRET);
  assert.equal(item['text/plain'], SECRET);
  const formats = Object.keys(item).filter((type) => type !== 'text/plain');
  assert.deepEqual(formats, [
    'electron application/osclipboard;format="CanIncludeInClipboardHistory"',
    'electron application/osclipboard;format="CanUploadToCloudClipboard"',
    'electron application/osclipboard;format="ExcludeClipboardContentFromMonitorProcessing"',
  ]);
  for (const format of formats)
    assert.deepEqual(item[format], new Uint8Array(4));
});

void test('a copy that lands while an earlier release is reading survives it', async () => {
  const state = {
    text: '',
    clears: 0,
    timers: new Map<number, () => void>(),
    handles: 0,
    read: () => {},
  };
  const clipboard = createSecretClipboard(
    {
      write: async (text) => {
        state.text = text;
      },
      readText: () => {
        const snapshot = state.text;
        return new Promise<string>((resolve) => {
          state.read = () => resolve(snapshot);
        });
      },
      clear: () => {
        state.clears++;
        state.text = '';
      },
    },
    {
      set(callback) {
        const handle = ++state.handles;
        state.timers.set(handle, callback);
        return handle;
      },
      cancel(handle) {
        state.timers.delete(handle as number);
      },
    },
  );
  assert.equal(await clipboard.write('first-secret'), true);
  const releasing = clipboard.release();
  await delay(0);
  assert.equal(await clipboard.write('second-secret'), true);
  state.read();
  await releasing;
  assert.equal(state.clears, 0);
  assert.equal(state.text, 'second-secret');
});

void test('the interval of an earlier secret never clears the secret copied after it', async () => {
  const state = {
    text: '',
    clears: 0,
    timers: new Map<number, () => void>(),
    handles: 0,
    holding: false,
    land: () => {},
  };
  const clipboard = createSecretClipboard(
    {
      write: (text) => {
        if (!state.holding) {
          state.text = text;
          return Promise.resolve();
        }
        return new Promise<void>((resolve) => {
          state.land = () => {
            state.text = text;
            resolve();
          };
        });
      },
      readText: async () => state.text,
      clear: () => {
        state.clears++;
        state.text = '';
      },
    },
    {
      set(callback) {
        const handle = ++state.handles;
        state.timers.set(handle, callback);
        return handle;
      },
      cancel(handle) {
        state.timers.delete(handle as number);
      },
    },
  );
  assert.equal(await clipboard.write('first-secret'), true);
  const first = [...state.timers.values()];
  state.holding = true;
  const second = clipboard.write('second-secret');
  await delay(0);
  for (const callback of first) callback();
  await delay(0);
  state.land();
  assert.equal(await second, true);
  await delay(0);
  assert.equal(state.clears, 0);
  assert.equal(state.text, 'second-secret');
  assert.equal(state.timers.size, 1);
});
