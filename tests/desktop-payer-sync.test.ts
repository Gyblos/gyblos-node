import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { readFile } from 'node:fs/promises';
import test from 'node:test';

import { DEVNET, DEVNET_USDC } from '@gyblos/config';
import { desktopBuyerFailure } from '@gyblos/desktop/buyer-error';
import { fundingHandlers } from '@gyblos/desktop/funding-handlers';
import { payerSync } from '@gyblos/desktop/payer-sync';
import { X402Budget } from '@gyblos/desktop/x402-budget';
import { createX402Handlers } from '@gyblos/desktop/x402-handlers';
import { ManagedBuyer } from '@gyblos/desktop/x402-managed';
import {
  PAYER_REBIND,
  X402_ACTION,
  type PayerRebind,
} from '@gyblos/desktop/x402-model';
import { automaticBuyer } from '@gyblos/desktop/x402-startup';
import { PAID_BUYER_CODES } from '@gyblos/node/constants';
import { BUYER_API, BUYER_SIDECAR } from '@gyblos/protocol/buyer-api';

import { devnetClient } from './support/desktop-network';

const OLD_PAYER = '11111111111111111111111111111111';
const NEW_PAYER = 'SysvarC1ock11111111111111111111111111111111';

function policy(
  payer: string,
): import('@gyblos/protocol/buyer-api').BuyerApiPolicy {
  return {
    version: BUYER_API.VERSION,
    policyId: '00000000-0000-4000-8000-000000000001',
    model: 'qwen3-0.6b',
    maxTokens: 128,
    maxAtomic: '0',
    network: DEVNET,
    mint: DEVNET_USDC,
    payer,
  };
}

function syncFixture(rebind: (address: string) => Promise<PayerRebind>) {
  const state = {
    payer: OLD_PAYER as string | null,
    active: null as string | null,
    requested: [] as string[],
    delivered: [] as number[][],
    keys: [] as Uint8Array[],
    rebinds: [] as string[],
  };
  let told = 0;
  const sync = payerSync({
    active: async () => state.active,
    key: async (address) => {
      state.requested.push(address);
      const key = new Uint8Array(64).fill(address === OLD_PAYER ? 1 : 2);
      state.keys.push(key);
      return key;
    },
    payer: () => state.payer,
    deliver: (key) => {
      state.delivered.push([...key]);
      return true;
    },
    rebind: async (address) => {
      state.rebinds.push(address);
      return rebind(address);
    },
    bound: () => {
      told++;
    },
  });
  return { state, sync, told: () => told };
}

void test('the host sends only the active wallet key, after binding the buyer to it', async () => {
  const { state, sync } = syncFixture(async (address) => {
    state.payer = address;
    return PAYER_REBIND.CHANGED;
  });
  await sync();
  assert.deepEqual(state.requested, []);
  state.active = OLD_PAYER;
  await sync();
  assert.deepEqual(state.rebinds, []);
  state.active = NEW_PAYER;
  await sync();
  assert.deepEqual(state.rebinds, [NEW_PAYER]);
  assert.deepEqual(state.requested, [OLD_PAYER, NEW_PAYER]);
  assert.deepEqual(
    state.delivered.map((key) => key[0]),
    [1, 2],
  );
  assert.ok(state.keys.every((key) => key.every((byte) => byte === 0)));
});

void test('a refused switch sends no key and waits for the next wallet action', async () => {
  const { state, sync } = syncFixture(async () => {
    void sync();
    return PAYER_REBIND.REFUSED;
  });
  state.active = NEW_PAYER;
  await sync(true);
  assert.deepEqual(state.rebinds, [NEW_PAYER]);
  await sync();
  assert.deepEqual(state.rebinds, [NEW_PAYER]);
  assert.deepEqual(state.requested, []);
  await sync(true);
  assert.deepEqual(state.rebinds, [NEW_PAYER, NEW_PAYER]);
});

void test('a deferred switch is tried again when the buyer starts', async () => {
  const { state, sync } = syncFixture(async () => PAYER_REBIND.DEFERRED);
  state.active = NEW_PAYER;
  await sync(true);
  await sync();
  assert.deepEqual(state.rebinds, [NEW_PAYER, NEW_PAYER]);
  assert.deepEqual(state.requested, []);
});

function runtime(maxAtomic = '0') {
  let saved: string | undefined;
  const budget = new X402Budget({
    read: async () => saved,
    write: async (text) => {
      saved = text;
    },
  });
  const checked = { ...policy(OLD_PAYER), maxAtomic };
  const client = devnetClient(budget, async () => Response.json(checked));
  const events: string[] = [];
  let connections = 0;
  const service = {
    start: async () => {
      events.push('start');
      return {
        url: 'http://127.0.0.1:8090/v1/chat/completions',
        token: 'synthetic-private-token',
      };
    },
    stop: async () => {},
    stopWhenIdle: async () => {
      events.push('stop');
      return true;
    },
    setPayer: async (address: string) => {
      events.push('payer ' + address);
      checked.payer = address;
    },
    connected: () => {
      connections++;
    },
    close: async () => {},
  };
  const buyer = automaticBuyer(service, client, budget);
  return {
    buyer,
    client,
    budget,
    checked,
    events,
    service,
    connections: () => connections,
  };
}

void test('switching the paying wallet restarts an idle managed buyer bound to the new address', async () => {
  const r = runtime();
  await r.buyer.start();
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(r.connections(), 1);
  await r.buyer.rebindPayer(NEW_PAYER);
  await new Promise((resolve) => setImmediate(resolve));
  assert.deepEqual(r.events, ['start', 'stop', 'payer ' + NEW_PAYER, 'start']);
  assert.equal(r.client.policy()?.payer, NEW_PAYER);
  assert.equal(r.connections(), 2);
  await r.buyer.close();
});

void test('a starting buyer is bound to the active wallet and then receives its key', async () => {
  const r = runtime();
  const delivered: string[] = [];
  const sync = payerSync({
    active: async () => NEW_PAYER,
    key: async (address) => {
      delivered.push(address);
      return new Uint8Array(64);
    },
    payer: () => r.client.policy()?.payer ?? null,
    deliver: () => true,
    rebind: async (address) => {
      try {
        await r.buyer.rebindPayer(address);
        return PAYER_REBIND.CHANGED;
      } catch {
        return PAYER_REBIND.DEFERRED;
      }
    },
  });
  r.service.connected = () => void sync();
  await r.buyer.start();
  for (let turn = 0; turn < 50 && !delivered.length; turn++)
    await new Promise((resolve) => setImmediate(resolve));
  assert.equal(r.client.policy()?.payer, NEW_PAYER);
  assert.deepEqual(delivered, [NEW_PAYER]);
  await r.buyer.close();
});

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

void test('an active chat budget blocks switching the paying wallet', async () => {
  const r = runtime('500');
  await r.buyer.start();
  await r.budget.authorize(r.checked, '1000');
  await assert.rejects(
    r.buyer.rebindPayer(NEW_PAYER),
    /Finish the current chat budget/,
  );
  assert.deepEqual(r.events, ['start']);
  await r.buyer.close();
});

class Worker extends EventEmitter {
  sent: unknown[] = [];
  postMessage(message: unknown) {
    this.sent.push(message);
  }
  kill() {}
}

void test('the managed buyer accepts a payer message only after it is ready', async () => {
  const worker = new Worker();
  const buyer = new ManagedBuyer(
    () => worker,
    () => {},
  );
  const message = { kind: BUYER_SIDECAR.PAYER, key: [1] };
  assert.equal(buyer.post(message), false);
  const opening = buyer.start('/tmp/synthetic-buyer-home');
  worker.emit('spawn');
  assert.equal(buyer.post(message), false);
  worker.emit('message', {
    kind: BUYER_SIDECAR.READY,
    url: 'http://127.0.0.1:8090/v1/chat/completions',
    token: 'synthetic-private-bearer',
  });
  await opening;
  assert.equal(buyer.post(message), true);
  assert.deepEqual(worker.sent, [message]);
  const closing = buyer.close();
  worker.emit('exit', 0);
  await closing;
});

void test('adding funds needs the paying wallet backed up', async () => {
  let fundable = false;
  const actions: string[] = [];
  const event = { sender: {}, senderFrame: {} };
  const service = fundingHandlers({
    accepts: () => true,
    fundable: async (payer) => payer === OLD_PAYER && fundable,
    policy: () => policy(OLD_PAYER),
    rpcUrl: async () => 'https://example.invalid',
    balance: async () => '0',
    resolveOffer: async () => undefined,
    remaining: async () => {
      throw new Error('unused');
    },
    copy: () => {
      actions.push('copy');
    },
    open: async () => {
      actions.push('faucet');
    },
  });
  assert.equal(await service.copy(event, [OLD_PAYER]), false);
  assert.equal(await service.faucet(event, [OLD_PAYER]), false);
  assert.equal((await service.balance(event, []))?.payer, OLD_PAYER);
  fundable = true;
  assert.equal(await service.copy(event, [OLD_PAYER]), true);
  assert.equal(await service.faucet(event, [OLD_PAYER]), true);
  assert.deepEqual(actions, ['copy', 'faucet']);
});

void test('a locked paying wallet explains how to pay without a review', () => {
  const failure = desktopBuyerFailure(
    {
      code: PAID_BUYER_CODES.PAYER_LOCKED,
      [BUYER_API.NEVER_SENT_FIELD]: true,
    },
    policy(OLD_PAYER),
  );
  assert.equal('neverSent' in failure && failure.neverSent, true);
  assert.match(failure.message, /unlock your wallet/);
  assert.match(failure.message, /local buyer pays from active/);
});
