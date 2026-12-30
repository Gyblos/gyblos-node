// Synthetic session peers and chain observations. No real RPC, wallets, model or payment operations.
import { mkdtemp } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { generateKeyPairSigner } from '@solana/kit';
import { SOLANA_DEVNET_CAIP2 } from '@x402/svm';
import { signBatchVoucher } from '@x402/svm/batch-settlement/client';

import { PROTOCOL_FEE } from '@gyblos/config';
import { batchSessionPathsIn } from '@gyblos/config/home-payments';
import {
  createBatchBuyer,
  createBatchSeller,
  type BatchSellerOptions,
} from '@gyblos/payments-upto/batch-session';
import type {
  PaymentSessionTerms,
  SessionRequest,
  SessionSettlement,
} from '@gyblos/protocol/payment-session';

import { CHANNEL_CLOSING, CHANNEL_OPEN, channelReads } from './channel-status';
import { observedSettlement } from './settlement-observation';

export async function sessionRig(nodes?: {
  owner?: Awaited<ReturnType<typeof generateKeyPairSigner>>;
  feePayer?: string;
  buyerNodeId?: string;
  sellerNodeId?: string;
  depositAtomic?: string;
  treasury?: string;
  transaction?: string;
  authorizer?: BatchSellerOptions['authorizer'];
  payer?: Awaited<ReturnType<typeof generateKeyPairSigner>>;
  mint?: string;
  network?: string;
  openingFunds?: (ended: Promise<unknown>) => Promise<void>;
  productionIdleWindows?: boolean;
  lifetimeMs?: number;
  clock?: () => number;
  maxInFlight?: number;
}) {
  const root = await mkdtemp(join(tmpdir(), 'gyb-batch-session-test-'));
  let now = nodes?.clock?.() ?? 1_800_000_000_000;
  const readTime = nodes?.clock ?? (() => now);
  const payer = nodes?.payer ?? (await generateKeyPairSigner());
  const authorizer = nodes?.authorizer ?? (await generateKeyPairSigner());
  const feePayer = await generateKeyPairSigner();
  const seller = nodes?.owner ?? (await generateKeyPairSigner());
  const treasury = await generateKeyPairSigner();
  const mint = await generateKeyPairSigner();
  const terms: PaymentSessionTerms = {
    buyer: payer.address,
    buyerNodeId: nodes?.buyerNodeId ?? '12'.repeat(32),
    owner: seller.address,
    sellerNodeId: nodes?.sellerNodeId ?? '34'.repeat(32),
    network: nodes?.network ?? SOLANA_DEVNET_CAIP2,
    mint: nodes?.mint ?? mint.address,
    payTo: seller.address,
    feePayer: nodes?.feePayer ?? feePayer.address,
    authorizer: authorizer.address,
    treasury: nodes?.treasury ?? treasury.address,
    protocolFeeBps: PROTOCOL_FEE.bps,
    depositAtomic: nodes?.depositAtomic ?? '1000',
    withdrawDelaySeconds: 900,
    expiresAt: now + (nodes?.lifetimeMs ?? 3_600_000),
  };
  const buyerOptions = {
    maxInFlight: nodes?.maxInFlight,
    terms,
    payer,
    now: readTime,
    paths: batchSessionPathsIn({ GYBLOS_HOME: root }, 'buyer'),
    hints: async () => ({
      blockhash: '11111111111111111111111111111111',
      lastValidBlockHeight: '1000',
      slot: '1',
    }),
  };
  const calls: string[] = [];
  let confirmed = true;
  let chainStatus: number | undefined = CHANNEL_OPEN;
  let outage = false;
  let duringRead = async () => {};
  const chain = channelReads(async () => {
    const status = chainStatus;
    await duringRead();
    if (outage) throw new Error('synthetic RPC outage');
    return status;
  });
  let opened = false;
  let chainSettlement: SessionSettlement | undefined;
  let recharged = 0n;
  const observeAt = (paths: BatchSellerOptions['paths'], id: string) =>
    observedSettlement(
      paths,
      confirmed && chainSettlement?.channelId === id
        ? chainSettlement
        : undefined,
    );
  const sellerOptions: BatchSellerOptions = {
    maxInFlight: nodes?.maxInFlight,
    terms,
    authorizer,
    now: readTime,
    paths: batchSessionPathsIn({ GYBLOS_HOME: root }, 'seller'),
    minSettlementAtomic: '100',
    ...(nodes?.productionIdleWindows
      ? {}
      : { idleMs: 1000, unusedIdleMs: 1000 }),
    openingFunds: nodes?.openingFunds,
    openingNeverLanded: async () => false,
    chainStatus: chain.read,
    observeOpening: async () => opened,
    observe: (id) => observeAt(sellerOptions.paths, id),
    facilitator: async () => ({
      closeSettled: async () => undefined,
      async verify(payment) {
        const raw = payment.payload;
        const voucher = raw.voucher as ReturnType<
          typeof signBatchVoucher
        > extends Promise<infer T>
          ? T
          : never;
        const expected = await signBatchVoucher(payer, {
          channelId: voucher.channelId,
          maxClaimableAmount: BigInt(voucher.maxClaimableAmount),
          expiresAt: voucher.expiresAt,
        });
        return {
          isValid: expected.signature === voucher.signature,
          payer: terms.buyer,
        };
      },
      async settle(payment, requirements) {
        const raw = payment.payload;
        calls.push(String(raw.type));
        if (raw.type === 'deposit') opened = true;
        if (raw.type === 'refund' || raw.type === 'seal') {
          const voucher = raw.voucher as {
            channelId: string;
            maxClaimableAmount: string;
          };
          chainSettlement = {
            channelId: voucher.channelId,
            chargedAtomic: voucher.maxClaimableAmount,
            refundedAtomic: String(
              BigInt(terms.depositAtomic) +
                recharged -
                BigInt(voucher.maxClaimableAmount),
            ),
            transaction: nodes?.transaction ?? 'synthetic-confirmed-close',
          };
        }
        return {
          success: true,
          transaction:
            raw.type === 'refund'
              ? (nodes?.transaction ?? 'synthetic-confirmed-close')
              : 'synthetic-open',
          network: requirements.network,
          payer: terms.buyer,
        };
      },
    }),
  };
  const buyer = await createBatchBuyer(buyerOptions);
  let service = await createBatchSeller(sellerOptions);
  const open = async () => service.open(await buyer.open());
  const request = (index: number, maxAtomic = '200'): SessionRequest => ({
    requestId: index.toString(16).padStart(32, '0'),
    requestDigest: index.toString(16).padStart(64, '0'),
    maxAtomic,
  });
  const serve = async (index: number, amount: string, verify = amount) => {
    const pending = request(index);
    await buyer.begin(pending);
    await service.reserve(pending, terms.buyerNodeId);
    const bill = await service.finish(pending.requestId, amount);
    const voucher = await buyer.approve(bill, verify);
    await service.accept(bill, voucher, terms.buyerNodeId);
    await buyer.acknowledge(pending.requestId);
    return { bill, voucher };
  };
  return {
    root,
    owner: seller,
    terms,
    buyer,
    buyerOptions,
    observeAt,
    recharge: (atomic: bigint) => {
      recharged += atomic;
    },
    sellerOptions,
    calls,
    request,
    serve,
    open,
    seller: () => service,
    async restart() {
      await service.dispose();
      service = await createBatchSeller(sellerOptions);
    },
    time: (value: number) => {
      now = value;
    },
    now: readTime,
    confirmed: (value: boolean) => {
      confirmed = value;
    },
    closing: (value: boolean) => {
      chainStatus = value ? CHANNEL_CLOSING : CHANNEL_OPEN;
    },
    frozenNode: chain.freeze,
    nodeAheadBy: chain.aheadBy,
    missingAccount: () => {
      chainStatus = undefined;
    },
    duringChainRead: (work: () => Promise<void>) => {
      duringRead = work;
    },
    outage: (value: boolean) => {
      outage = value;
    },
    async dispose() {
      await buyer.dispose();
      await service.dispose();
    },
  };
}
