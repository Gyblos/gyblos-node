import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';

import {
  createKeyPairSignerFromBytes,
  createKeyPairSignerFromPrivateKeyBytes,
} from '@solana/kit';

import { payerSync } from '@gyblos/desktop/payer-sync';
import { createWalletService, WALLET_STATUS } from '@gyblos/desktop/wallet';
import { createDesktopWalletSession } from '@gyblos/desktop/wallet-session';
import { PAYER_REBIND } from '@gyblos/desktop/x402-model';

import { disposableProtection } from './support/portable-backup-fixture';

const LOCKED_CODE = 'PAID_BUYER_PAYER_LOCKED';

async function fixture(context: { after(fn: () => Promise<void>): void }) {
  const home = await mkdtemp(join(tmpdir(), 'gyblos-wallet-payer-'));
  context.after(() => rm(home, { recursive: true, force: true }));
  const root = join(home, 'wallet');
  const protection = disposableProtection();
  const existing = await createWalletService(root, protection).summary();
  const denied = { value: false };
  const guarded = {
    ...protection,
    decrypt: async (value: Buffer) => {
      if (denied.value) throw new Error('synthetic denial');
      return protection.decrypt(value);
    },
  };
  const dialogs = {
    approve: async () => false,
    save: async () => null,
    select: async () => null,
  };
  return {
    address: existing.address!,
    denied,
    open(paying?: { changed?(): Promise<unknown> }) {
      return createDesktopWalletSession(
        root,
        guarded,
        dialogs,
        new AbortController().signal,
        async () => true,
        paying,
      );
    },
  };
}

function buyer(bound: string) {
  let connected = false;
  let key: Uint8Array | null = null;
  let deliveries = 0;
  const connect = () => {
    connected = true;
    key = null;
  };
  return {
    connect,
    restart: connect,
    policyPayer: () => (connected ? bound : null),
    deliveries: () => deliveries,
    deliver(value: Uint8Array) {
      deliveries += 1;
      if (!connected) return false;
      key = Uint8Array.from(value);
      return true;
    },
    async paidMessage() {
      if (!connected || !key) throw new Error(LOCKED_CODE);
      const signer = await createKeyPairSignerFromBytes(key);
      if (signer.address !== bound) throw new Error(LOCKED_CODE);
      return signer.address;
    },
  };
}

function wire(
  session: ReturnType<typeof createDesktopWalletSession>,
  side: ReturnType<typeof buyer>,
) {
  return payerSync({
    active: async () => {
      const wallet = await session.summary();
      return wallet.status === WALLET_STATUS.READY ? wallet.address : null;
    },
    key: (address) => session.payingKey(address),
    payer: () => side.policyPayer(),
    deliver: (key) => side.deliver(key),
    rebind: async () => PAYER_REBIND.DEFERRED,
  });
}

void test('a wallet unlocked before the buyer connects delivers its key once the buyer connects', async (context) => {
  const f = await fixture(context);
  const side = buyer(f.address);
  let sync: (walletChanged?: boolean) => Promise<void> = async () => {};
  const session = f.open({ changed: () => sync(true) });
  sync = wire(session, side);
  await session.unlockExisting();
  side.connect();
  await sync();
  assert.equal(await side.paidMessage(), f.address);
  side.restart();
  await sync();
  assert.equal(await side.paidMessage(), f.address);
});

void test('a buyer that connects while the wallet is locked receives the key when the wallet unlocks', async (context) => {
  const f = await fixture(context);
  const side = buyer(f.address);
  let sync: (walletChanged?: boolean) => Promise<void> = async () => {};
  const session = f.open({ changed: () => sync(true) });
  sync = wire(session, side);
  side.connect();
  await sync();
  await assert.rejects(side.paidMessage(), { message: LOCKED_CODE });
  await session.unlockExisting();
  assert.equal(await side.paidMessage(), f.address);
});

async function otherPayer() {
  const signer = await createKeyPairSignerFromPrivateKeyBytes(
    new Uint8Array(32).fill(3),
  );
  return signer.address;
}

void test('a buyer that pays from another address gets no key when the wallet unlocks first', async (context) => {
  const f = await fixture(context);
  const side = buyer(await otherPayer());
  let sync: (walletChanged?: boolean) => Promise<void> = async () => {};
  const session = f.open({ changed: () => sync(true) });
  sync = wire(session, side);
  await session.unlockExisting();
  side.connect();
  await sync();
  assert.equal(side.deliveries(), 0);
  await assert.rejects(side.paidMessage(), { message: LOCKED_CODE });
});

void test('a buyer that pays from another address gets no key when it connects first', async (context) => {
  const f = await fixture(context);
  const side = buyer(await otherPayer());
  let sync: (walletChanged?: boolean) => Promise<void> = async () => {};
  const session = f.open({ changed: () => sync(true) });
  sync = wire(session, side);
  side.connect();
  await sync();
  await session.unlockExisting();
  await sync();
  assert.equal(side.deliveries(), 0);
  await assert.rejects(side.paidMessage(), { message: LOCKED_CODE });
});

void test('a denied startup unlock sends no key until the manual unlock, which then reaches the buyer', async (context) => {
  const f = await fixture(context);
  const side = buyer(f.address);
  let sync: (walletChanged?: boolean) => Promise<void> = async () => {};
  const session = f.open({ changed: () => sync(true) });
  sync = wire(session, side);
  f.denied.value = true;
  side.connect();
  await session.unlockExisting();
  await sync();
  await assert.rejects(side.paidMessage(), { message: LOCKED_CODE });
  f.denied.value = false;
  await session.activate();
  assert.equal(await side.paidMessage(), f.address);
});
