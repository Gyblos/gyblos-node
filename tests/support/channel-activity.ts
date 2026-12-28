import assert from 'node:assert/strict';
import { mkdtemp } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { TestContext } from 'node:test';

import { getTransferSolInstruction } from '@solana-program/system';
import {
  AuthorityType,
  getCloseAccountInstruction,
  getCreateAssociatedTokenIdempotentInstructionAsync,
  getSetAuthorityInstruction,
  getTransferInstruction,
} from '@solana-program/token';
import {
  AccountRole,
  address,
  generateKeyPairSigner,
  getU64Encoder,
  type Instruction,
  type KeyPairSigner,
} from '@solana/kit';
import { SOLANA_TESTNET_CAIP2 } from '@x402/svm';
import {
  distributeInstruction,
  sealInstruction,
  UPTO_PROGRAM,
  uptoTokenAccount,
} from 'x402-upto-metered';

import { batchSessionPathsIn, PROTOCOL_FEE } from '@gyblos/config';
import { TOKEN_PROGRAM_ADDRESS } from '@gyblos/config/solana-programs';
import {
  batchSessionObserver,
  openBatchBuyerBackend,
  openBatchSellerBackend,
  recoverBatchBuyer,
} from '@gyblos/payments-upto/batch-session';
import { paymentSplits } from '@gyblos/protocol/payment-binding';
import type {
  PaymentSessionTerms,
  SessionVoucher,
} from '@gyblos/protocol/payment-session';

import { settleInstructions } from './channel-payout';
import { nativeVm } from './paid-native-vm';
import { sessionNativeRpc } from './session-native-rpc';

export const GRACE_SECONDS = 900;
export const CHARGE = '40';
const DEPOSIT = '1000';
const TOP_UP = 3;
const WITHDRAW_PAYER = 8;
const RPC_URL = 'http://127.0.0.1:9';

type Vm = Awaited<ReturnType<typeof nativeVm>>;

export function channelActivity(
  vm: Vm,
  terms: PaymentSessionTerms,
  channelId: string,
) {
  const channel = address(channelId);
  const mint = address(terms.mint);
  const account = (owner: string) =>
    uptoTokenAccount(owner, terms.mint, TOKEN_PROGRAM_ADDRESS);
  const createAccount = async (owner: string) =>
    vm.send([
      await getCreateAssociatedTokenIdempotentInstructionAsync({
        payer: vm.feePayer,
        owner: address(owner),
        mint,
      }),
    ]);
  const transfer = async (from: KeyPairSigner, to: string, amount: bigint) =>
    getTransferInstruction({
      source: await account(from.address),
      destination: await account(to),
      authority: from,
      amount,
    });
  let mentions = 0n;
  return {
    account,
    createAccount,
    transfer,
    async topUp(amount: bigint) {
      const instruction = {
        programAddress: address(UPTO_PROGRAM.id),
        accounts: [
          {
            address: vm.payer.address,
            role: AccountRole.WRITABLE_SIGNER,
            signer: vm.payer,
          },
          { address: channel, role: AccountRole.WRITABLE },
          {
            address: await account(vm.payer.address),
            role: AccountRole.WRITABLE,
          },
          { address: await account(channel), role: AccountRole.WRITABLE },
          { address: mint, role: AccountRole.READONLY },
          {
            address: address(TOKEN_PROGRAM_ADDRESS),
            role: AccountRole.READONLY,
          },
        ],
        data: Uint8Array.from([TOP_UP, ...getU64Encoder().encode(amount)]),
      };
      await vm.send([instruction]);
    },
    async otherWallet(amount: bigint) {
      const signer = await generateKeyPairSigner();
      await createAccount(signer.address);
      await vm.send([await transfer(vm.payer, signer.address, amount)]);
      return signer;
    },
    async tokensToEscrow() {
      const otherWallet = await this.otherWallet(5n);
      await createAccount(channel);
      const sent = await transfer(otherWallet, channel, 1n);
      await vm.send([
        {
          ...sent,
          accounts: [
            ...sent.accounts,
            { address: channel, role: AccountRole.READONLY },
          ],
        },
      ]);
    },
    async closeBuyerAccount() {
      await this.otherWallet(await vm.balance(terms.buyer));
      await vm.send([
        getCloseAccountInstruction({
          account: await account(terms.buyer),
          destination: vm.payer.address,
          owner: vm.payer,
        }),
      ]);
    },
    async withoutBuyerAccount(
      instructions: readonly Instruction[],
      how: 'closed' | 'handed over',
    ) {
      const other = await this.otherWallet(await vm.balance(terms.buyer));
      const owned = await account(terms.buyer);
      const owner = (from: KeyPairSigner, to: KeyPairSigner) =>
        getSetAuthorityInstruction({
          owned,
          owner: from,
          authorityType: AuthorityType.AccountOwner,
          newAuthority: to.address,
        });
      await vm.send(
        how === 'closed'
          ? [
              getCloseAccountInstruction({
                account: owned,
                destination: vm.payer.address,
                owner: vm.payer,
              }),
              ...instructions,
              await getCreateAssociatedTokenIdempotentInstructionAsync({
                payer: vm.feePayer,
                owner: address(terms.buyer),
                mint,
              }),
            ]
          : [owner(vm.payer, other), ...instructions, owner(other, vm.payer)],
      );
    },
    async donate(amount: bigint) {
      const other = await this.otherWallet(amount);
      await vm.send([await transfer(other, channel, amount)]);
    },
    latest: () => vm.history.signatures(channel, undefined, 1)[0]?.signature,
    async mention(count: number) {
      for (let index = 0; index < count; index++) {
        const pay = getTransferSolInstruction({
          source: vm.payer,
          destination: vm.payer.address,
          amount: ++mentions,
        });
        await vm.send([
          {
            ...pay,
            accounts: [
              ...pay.accounts,
              { address: channel, role: AccountRole.READONLY },
            ],
          },
        ]);
      }
    },
    seal: () => sealInstruction(channel),
    distribute: () =>
      distributeInstruction({
        channelId: channel,
        payer: terms.buyer,
        payee: terms.feePayer,
        rentPayer: terms.feePayer,
        mint: terms.mint,
        tokenProgram: TOKEN_PROGRAM_ADDRESS,
        network: terms.network,
        splits: paymentSplits(terms),
      }),
    async takeRefund(payer: KeyPairSigner = vm.payer) {
      const instruction = {
        programAddress: address(UPTO_PROGRAM.id),
        accounts: [
          {
            address: payer.address,
            role: AccountRole.WRITABLE_SIGNER,
            signer: payer,
          },
          { address: channel, role: AccountRole.WRITABLE },
          { address: await account(channel), role: AccountRole.WRITABLE },
          { address: await account(terms.buyer), role: AccountRole.WRITABLE },
          { address: mint, role: AccountRole.READONLY },
          {
            address: address(TOKEN_PROGRAM_ADDRESS),
            role: AccountRole.READONLY,
          },
        ],
        data: Uint8Array.of(WITHDRAW_PAYER),
      };
      await vm.send([instruction]);
    },
    settle: (voucher: SessionVoucher) =>
      vm.send(settleInstructions(terms.buyer, voucher)),
    async payOut(voucher: SessionVoucher) {
      await this.settle(voucher);
      await vm.send([await this.distribute()]);
    },
  };
}

export type ChannelActivity = ReturnType<typeof channelActivity>;

async function activityWorld(t: TestContext) {
  let now = 1_800_000_000_000;
  t.mock.method(Date, 'now', () => now);
  t.mock.method(globalThis, 'fetch', async () =>
    assert.fail('External RPC forbidden'),
  );
  const vm = await nativeVm(() => now, SOLANA_TESTNET_CAIP2);
  return {
    vm,
    chain: sessionNativeRpc(vm),
    now: () => now,
    advance(seconds: number) {
      now += seconds * 1000;
      vm.time(Math.floor(now / 1000));
    },
  };
}

export async function activityRig(
  t: TestContext,
  beforeOpening?: (activity: ChannelActivity) => Promise<void>,
  world?: Awaited<ReturnType<typeof activityWorld>>,
) {
  const shared = world ?? (await activityWorld(t));
  const { vm, chain, now, advance } = shared;
  const root = await mkdtemp(join(tmpdir(), 'gyb-channel-activity-'));
  const terms: PaymentSessionTerms = {
    buyer: vm.payer.address,
    buyerNodeId: '12'.repeat(32),
    owner: vm.seller.address,
    sellerNodeId: '34'.repeat(32),
    network: vm.network,
    mint: vm.mint.address,
    payTo: vm.seller.address,
    feePayer: vm.feePayer.address,
    authorizer: vm.authorizer.address,
    treasury: vm.fee.address,
    protocolFeeBps: PROTOCOL_FEE.bps,
    depositAtomic: DEPOSIT,
    expiresAt: now() + 86_400_000,
    withdrawDelaySeconds: GRACE_SECONDS,
  };
  const paths = {
    buyer: batchSessionPathsIn({ GYBLOS_HOME: root }, 'buyer'),
    seller: batchSessionPathsIn({ GYBLOS_HOME: root }, 'seller'),
  };
  const base = { rpcUrl: RPC_URL, rpc: chain.rpc, now };
  const buyerBackend = openBatchBuyerBackend({
    ...base,
    paths: paths.buyer,
    payer: vm.payer,
  });
  const buyer = await buyerBackend.create(terms);
  t.after(buyer.dispose);
  const payload = await buyer.open();
  const sellerBackend = openBatchSellerBackend({
    ...base,
    paths: paths.seller,
    feePayer: vm.feePayer,
    authorizer: vm.authorizer,
    signer: vm.signer,
  });
  const seller = await sellerBackend.create(terms, payload);
  t.after(seller.dispose);
  const { channelId } = buyer.snapshot();
  const activity = channelActivity(vm, terms, channelId);
  await beforeOpening?.(activity);
  await seller.open(payload);
  return {
    vm,
    chain,
    terms,
    paths,
    environment: { GYBLOS_HOME: root },
    channelId,
    another: () => activityRig(t, undefined, shared),
    seller,
    activity,
    advance,
    async serve(index: number, charge = CHARGE) {
      const asked = {
        requestId: index.toString(16).padStart(32, '0'),
        requestDigest: index.toString(16).padStart(64, '0'),
        maxAtomic: String(Math.max(200, Number(charge))),
      };
      await buyer.begin(asked);
      await seller.reserve(asked, terms.buyerNodeId);
      const bill = await seller.finish(asked.requestId, charge);
      const voucher = await buyer.approve(bill, charge);
      await seller.accept(bill, voucher, terms.buyerNodeId);
      await buyer.acknowledge(asked.requestId);
      return voucher;
    },
    async poll(times: number) {
      for (let index = 0; index < times; index++) {
        advance(15);
        const settled = await seller.tick().catch(() => undefined);
        if (settled) return { settled, polls: index + 1 };
      }
      return undefined;
    },
    status: () =>
      batchSessionObserver({
        ...base,
        paths: paths.buyer,
        terms,
      }).status(channelId, t.signal),
    unchanged: () =>
      batchSessionObserver({
        ...base,
        paths: paths.buyer,
        terms,
      }).unchanged(channelId, t.signal),
    observed: () =>
      batchSessionObserver({
        ...base,
        paths: paths.buyer,
        terms,
      }).settlement(channelId, t.signal),
    async sellerReturns() {
      await seller.dispose();
      const returned = await sellerBackend.create(terms);
      t.after(returned.dispose);
      return returned;
    },
    async buyerReturns() {
      await buyer.dispose();
      const returned = await buyerBackend.create(terms);
      t.after(returned.dispose);
      return returned;
    },
    async withdraw(times: number) {
      await buyer.dispose();
      for (let index = 0; index < times; index++) {
        const result = await recoverBatchBuyer({
          ...base,
          paths: paths.buyer,
          payer: vm.payer,
          sleep: async () => {},
        });
        if (result?.settlement) return result.settlement;
        advance(GRACE_SECONDS + 10);
      }
      return undefined;
    },
  };
}
