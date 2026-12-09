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
