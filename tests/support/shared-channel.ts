import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { syncBuiltinESMExports } from 'node:module';
import { join } from 'node:path';
import type { TestContext } from 'node:test';

import {
  getSignatureFromTransaction,
  getTransactionDecoder,
} from '@solana/kit';

import {
  batchSellerPathsIn,
  batchSessionPathsIn,
} from '@gyblos/config/home-payments';
import {
  createBatchBuyer,
  createBatchSeller,
  openBatchSellerRegistry,
} from '@gyblos/payments-upto/batch-session';
import type {
  PaymentSessionTerms,
  SessionSeller,
} from '@gyblos/protocol/payment-session';

import { sellerRegistryRig } from './seller-session-registry';
import { sessionNativeRpc } from './session-native-rpc';

export const SHARED_CHANNEL_NOW = 1_800_000_000_000;
export const TWIN_LIFETIME_MS = 600_000;
export const TWIN_ID = 'ab'.repeat(32);

type Registry = Awaited<ReturnType<typeof openBatchSellerRegistry>>;
type Buyer = Awaited<ReturnType<typeof createBatchBuyer>>;

export interface ChannelIdentity {
  terms: PaymentSessionTerms;
  buyer: Buyer;
  payload: string;
}

export async function sharedChannelRig(t: TestContext) {
  let now = SHARED_CHANNEL_NOW;
  let drops = false;
  let salt = 7;
  t.mock.method(Date, 'now', () => now);
  t.mock.method(globalThis, 'fetch', async () =>
    assert.fail('External RPC forbidden'),
  );
  const random = crypto.randomBytes;
  t.mock.method(crypto, 'randomBytes', (size: number) =>
    size === 8 ? Buffer.alloc(size, salt) : random(size),
  );
  syncBuiltinESMExports();
  t.after(() => {
    t.mock.restoreAll();
    syncBuiltinESMExports();
  });
  const rig = await sellerRegistryRig(4, { buyerCount: 1 });
  t.after(rig.dispose);
  const { vm } = rig;
  const [owner] = rig.buyers;
  assert.ok(owner);
  const { payer } = owner;
  const before = await vm.balance(payer.address);
  const shared = vm.hints();
  const signer: typeof vm.signer = {
    ...vm.signer,
    sendTransaction: async (...args) =>
      drops
        ? getSignatureFromTransaction(
            getTransactionDecoder().decode(Buffer.from(args[0], 'base64')),
          )
        : vm.signer.sendTransaction(...args),
    confirmTransaction: async (...args) => {
      if (drops) throw new Error('synthetic confirmation timeout');
      return vm.signer.confirmTransaction(...args);
    },
  };
  const chain = sessionNativeRpc(vm);
  const identityOptions = (terms: PaymentSessionTerms, hints = shared) => ({
    terms,
    payer,
    now: () => now,
    hints: async () => ({
      blockhash: hints.recentBlockhash,
      lastValidBlockHeight: hints.lastValidBlockHeight,
      slot: hints.recentSlot,
    }),
  });
  return {
    vm,
    root: rig.root,
    paths: rig.paths,
    owner,
    spent: async () => before - (await vm.balance(payer.address)),
    advance: (milliseconds: number) => {
      now += milliseconds;
      vm.time(Math.floor(now / 1000));
    },
    dropDeposits: (value: boolean) => void (drops = value),
    chain,
    async renewed(): Promise<ChannelIdentity> {
      salt++;
      const terms = {
        ...owner.terms,
        buyerNodeId: TWIN_ID,
        expiresAt: owner.terms.expiresAt + 1,
      };
      const buyer = await createBatchBuyer({
        ...identityOptions(terms, vm.hints()),
        paths: batchSessionPathsIn(
          { GYBLOS_HOME: join(rig.root, 'renewed') },
          'buyer',
        ),
      });
      t.after(buyer.dispose);
      return { terms, buyer, payload: await buyer.open() };
    },
    async registry(home?: string) {
      const registry = await openBatchSellerRegistry({
        ...rig.options,
        ...(home && {
          paths: batchSellerPathsIn({ GYBLOS_HOME: join(rig.root, home) }),
        }),
        rpc: chain.rpc,
        now: () => now,
        signer,
      });
      t.after(() => registry.dispose());
      return registry;
    },
    async twin(
      changes: Partial<PaymentSessionTerms> = {},
    ): Promise<ChannelIdentity> {
      const terms = {
        ...owner.terms,
        buyerNodeId: TWIN_ID,
        expiresAt: SHARED_CHANNEL_NOW + TWIN_LIFETIME_MS,
        ...changes,
      };
      const buyer = await createBatchBuyer({
        ...identityOptions(terms),
        paths: batchSessionPathsIn(
          { GYBLOS_HOME: join(rig.root, `twin-${terms.sellerNodeId}`) },
          'buyer',
        ),
      });
      t.after(buyer.dispose);
      return { terms, buyer, payload: await buyer.open() };
    },
    async servedRecord({ buyer, terms, payload }: ChannelIdentity) {
      const paths = batchSessionPathsIn(
        { GYBLOS_HOME: join(rig.root, 'served') },
        'seller',
      );
      const session = await createBatchSeller({
        terms,
        paths,
        authorizer: vm.authorizer,
        now: () => now,
        observe: async () => undefined,
        observeOpening: async () => true,
        openingNeverLanded: async () => false,
        chainStatus: async () => undefined,
        facilitator: async () => ({
          verify: async () => ({ isValid: true, payer: terms.buyer }),
          settle: async () => assert.fail('Nothing to settle'),
          closeSettled: async () => undefined,
        }),
      });
      await session.open(payload);
      await chargeQuestion(session, { buyer, terms, payload }, '700', '7');
      await session.dispose();
      return readFile(paths.state, 'utf8');
    },
    async serve(registry: Registry, identity: ChannelIdentity) {
      const { terms, payload } = identity;
      const session = await registry
        .backend(terms.buyerNodeId)
        .create(terms, payload);
      t.after(session.dispose);
      await session.open(payload);
      return session;
    },
  };
}

export async function chargeQuestion(
  session: SessionSeller,
  { buyer, terms }: ChannelIdentity,
  amount: string,
  mark = '1',
) {
  const asked = {
    requestId: mark.repeat(32),
    requestDigest: mark.repeat(64),
    maxAtomic: amount,
  };
  await buyer.begin(asked);
  await session.reserve(asked, terms.buyerNodeId);
  const bill = await session.finish(asked.requestId, amount);
  const voucher = await buyer.approve(bill, amount);
  await session.accept(bill, voucher, terms.buyerNodeId);
  await buyer.acknowledge(asked.requestId);
  return voucher;
}

export const parsed = (text: string) => {
  const value: unknown = JSON.parse(text);
  assert.ok(value && typeof value === 'object');
  return value;
};
