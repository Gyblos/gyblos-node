import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import test from 'node:test';

import { payerSync } from '@gyblos/desktop/payer-sync';
import { createX402Handlers } from '@gyblos/desktop/x402-handlers';
import { PAYER_REBIND, X402_ACTION } from '@gyblos/desktop/x402-model';

import {
  NEW_PAYER,
  OLD_PAYER,
  runtime,
  syncFixture,
} from './support/desktop-payer';

void test('a restored wallet reaches a window that read the status before the buyer was bound to it', async () => {
  const r = runtime();
  let active: string | null = null;
  let told = 0;
  const sync = payerSync({
    active: async () => active,
    key: async () => new Uint8Array(64),
    payer: () => r.client.policy()?.payer ?? null,
    deliver: () => true,
    rebind: async (address) => {
      await r.buyer.rebindPayer(address);
      return PAYER_REBIND.CHANGED;
    },
    bound: () => {
      told++;
    },
  });
  r.service.connected = () => void sync();
  const frame = {};
  const contents = {};
  const handle = createX402Handlers(
    r.client,
    r.budget,
    { contents, mainFrame: () => frame, destroyed: () => false },
    async () => {},
    r.buyer,
  );
  const shownPayer = async () =>
    (
      await handle({ sender: contents, senderFrame: frame }, [
        { action: X402_ACTION.STATUS },
      ])
    ).policy?.payer;
  assert.equal(await shownPayer(), OLD_PAYER);
  active = NEW_PAYER;
  const rebinding = sync(true);
  assert.equal(await shownPayer(), OLD_PAYER);
  assert.equal(told, 0);
  await rebinding;
  assert.equal(told, 1);
  assert.equal(await shownPayer(), NEW_PAYER);
  await sync();
  assert.equal(told, 1);
  await r.buyer.close();
});

void test('the window is told about a wallet the buyer took after a refused switch, and not about the refusal', async () => {
  const { state, sync, told } = syncFixture(async () => PAYER_REBIND.REFUSED);
  state.active = NEW_PAYER;
  await sync(true);
  assert.equal(told(), 0);
  state.payer = NEW_PAYER;
  await sync();
  assert.equal(told(), 1);
});

void test('the window is told when a wallet switch leaves the buyer stopped, and again when it returns', async () => {
  const r = runtime();
  let told = 0;
  const sync = payerSync({
    active: async () => NEW_PAYER,
    key: async () => new Uint8Array(64),
    payer: () => r.client.policy()?.payer ?? null,
    deliver: () => true,
    rebind: async (address) => {
      try {
        await r.buyer.rebindPayer(address);
        return PAYER_REBIND.CHANGED;
      } catch {
        return PAYER_REBIND.REFUSED;
      }
    },
    bound: () => {
      told++;
    },
  });
  await r.buyer.start();
  const { start } = r.service;
  r.service.stopWhenIdle = async () => {
    r.client.disconnect();
    return true;
  };
  r.service.start = async () => {
    throw new Error('synthetic failed start');
  };
  await sync(true);
  assert.equal(r.client.policy(), null);
  assert.equal(told, 1);
  r.service.start = start;
  r.service.connected = () => void sync();
  await r.buyer.start();
  for (let turn = 0; turn < 50 && told < 2; turn++)
    await new Promise((resolve) => setImmediate(resolve));
  assert.equal(r.client.policy()?.payer, NEW_PAYER);
  assert.equal(told, 2);
  await r.buyer.close();
});

void test('a window that cannot be told never keeps the wallet key from the buyer', async () => {
  const delivered: (number | undefined)[] = [];
  const sync = payerSync({
    active: async () => NEW_PAYER,
    key: async () => new Uint8Array(64).fill(2),
    payer: () => NEW_PAYER,
    deliver: (key) => {
      delivered.push(key[0]);
      return true;
    },
    rebind: async () => PAYER_REBIND.CHANGED,
    bound: () => {
      throw new Error('synthetic disposed frame');
    },
  });
  await sync();
  assert.deepEqual(delivered, [2]);
});

void test('the host tells the window about the bound wallet and the window reads the buyer status again', async () => {
  const read = (path: string) => readFile(`apps/desktop/src/${path}`, 'utf8');
  assert.match(
    await read('x402-host.ts'),
    /bound: \(\) => \{[\s\S]{0,120}?mainFrame\.send\(DESKTOP_X402\.PAYER_CHANNEL\)/,
  );
  assert.match(
    await read('preload.ts'),
    /ipcRenderer\.on\(DESKTOP_X402\.PAYER_CHANNEL, receive\)/,
  );
  assert.match(
    await read('ui/useX402.ts'),
    /desktopX402\?\.onPayer\(\(\) => void refresh\(\)\)/,
  );
});
