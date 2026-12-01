import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import test from 'node:test';

import { DEVNET, DEVNET_USDC } from '@gyblos/config';
import { desktopBuyerFailure } from '@gyblos/desktop/buyer-error';
import { fundingHandlers } from '@gyblos/desktop/funding-handlers';
import { payerSync } from '@gyblos/desktop/payer-sync';
import { X402Budget } from '@gyblos/desktop/x402-budget';
import { X402Client } from '@gyblos/desktop/x402-client';
import { ManagedBuyer } from '@gyblos/desktop/x402-managed';
import { automaticBuyer } from '@gyblos/desktop/x402-startup';
import { PAID_BUYER_CODES } from '@gyblos/node/constants';
import { BUYER_API, BUYER_SIDECAR } from '@gyblos/protocol/buyer-api';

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

void test('the host sends the bound wallet key and rebinds only after a wallet change', async () => {
  let payer: string | null = OLD_PAYER;
  let active: string | null = null;
  const delivered: number[][] = [];
  const requested: string[] = [];
  const rebinds: string[] = [];
  const keys: Uint8Array[] = [];
  const sync = payerSync({
    active: async () => active,
    key: async (address) => {
      requested.push(address);
      const key = new Uint8Array(64).fill(address === OLD_PAYER ? 1 : 2);
      keys.push(key);
      return key;
    },
    payer: () => payer,
    deliver: (key) => {
      delivered.push([...key]);
      return true;
    },
    rebind: async (next) => {
      rebinds.push(next);
      payer = next;
    },
  });
  await sync();
  assert.deepEqual(requested, []);
  active = OLD_PAYER;
  await sync();
  active = NEW_PAYER;
  await sync();
  assert.deepEqual(rebinds, []);
  assert.deepEqual(requested, [OLD_PAYER, OLD_PAYER]);
  await sync(true);
  assert.deepEqual(rebinds, [NEW_PAYER]);
  assert.deepEqual(requested, [OLD_PAYER, OLD_PAYER, NEW_PAYER]);
  assert.deepEqual(
    delivered.map((key) => key[0]),
    [1, 1, 2],
  );
  assert.ok(keys.every((key) => key.every((byte) => byte === 0)));
});

void test('a refused switch keeps paying from the bound wallet without restarting again', async () => {
  const requested: string[] = [];
  let rebinds = 0;
  const sync = payerSync({
    active: async () => NEW_PAYER,
    key: async (address) => {
      requested.push(address);
      return new Uint8Array(64);
    },
    payer: () => OLD_PAYER,
    deliver: () => true,
    rebind: async () => {
      rebinds++;
      void sync();
      throw new Error('An open channel keeps the current payer.');
    },
  });
  await sync(true);
  assert.equal(rebinds, 1);
  assert.deepEqual(requested, [OLD_PAYER, OLD_PAYER]);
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
  const client = new X402Client(budget, async () => Response.json(checked));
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
    connections: () => connections,
  };
}

void test('switching the paying wallet restarts an idle managed buyer bound to the new address', async () => {
  const r = runtime();
  await r.buyer.start();
  assert.equal(r.connections(), 1);
  await r.buyer.rebindPayer(NEW_PAYER);
  assert.deepEqual(r.events, ['start', 'stop', 'payer ' + NEW_PAYER, 'start']);
  assert.equal(r.client.policy()?.payer, NEW_PAYER);
  assert.equal(r.connections(), 2);
  await r.buyer.close();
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
    resolveOffer: () => undefined,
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
});
