import { randomUUID } from 'node:crypto';

import { getBase58Decoder } from '@solana/kit';
import { encodeVoucherMessageBytes } from '@x402/svm';
import { distributeInstruction, UPTO_CHANNEL_ACCOUNT } from 'x402-upto-metered';

import {
  MAINNET,
  MAINNET_GYBLOS_TREASURY,
  MAINNET_USDC,
  PROTOCOL_FEE,
} from '@gyblos/config/network';
import { TOKEN_PROGRAM_ADDRESS } from '@gyblos/config/solana-programs';
import { channelCost, priceFor } from '@gyblos/gateway/managed-pricing';
import { batchRequest } from '@gyblos/gateway/merchant-batch';
import {
  base58Decode,
  base58Encode,
} from '@gyblos/metrics-collector/chain/base58';
import { CHAIN_LAYOUT } from '@gyblos/metrics-collector/constants';
import {
  paymentSplits,
  settlementShares,
} from '@gyblos/protocol/payment-binding';
import { PAYMENT_SESSION } from '@gyblos/protocol/payment-session';
import {
  sellerReceiptDigestV2,
  signBuyerReceiptV2,
  signSellerReceiptV2,
} from '@gyblos/protocol/receipt-v2';
import {
  RECEIPT_V3,
  sellerReceiptDigestV3,
  signBuyerReceiptV3,
  signSellerReceiptV3,
  splitReceiptAmounts,
  type SplitReceiptChannel,
} from '@gyblos/protocol/receipt-v3';

import { distribution } from './analytics-distribution';
import { day } from './analytics-market';
import {
  fakeChainRpc,
  plainTx,
  PROGRAM,
  withSignature,
} from './metrics-collector-chain';
import { receiptSigner } from './receipt-fixture';
import {
  paidBuyerRecord,
  paidReceiptFixture,
  receiptAddress,
} from './receipt-v2';

export const now = Date.now();
export const through = now - (now % day);
export function pilot() {
  const f = paidReceiptFixture();
  const authorizer = receiptSigner();
  const pin = {
    channel: f.record.channel.channelId,
    payer: f.record.channel.payer,
    authorizer: getBase58Decoder().decode(
      Buffer.from(authorizer.nodeId, 'hex'),
    ),
    seller: f.seller.nodeId,
    buyer: f.buyer.nodeId,
    owner: f.record.owner,
    feePayer: receiptAddress(9),
    payTo: receiptAddress(8),
    model: f.record.selection.modelId,
    prices: f.record.pricing.prices,
  };
  const voucher = async (value: number) => {
    const bytes = encodeVoucherMessageBytes({
      channelId: pin.channel,
      cumulativeAmount: BigInt(value),
      expiresAt: 0n,
    });
    return {
      channelId: pin.channel,
      maxClaimableAmount: String(value),
      expiresAt: PAYMENT_SESSION.voucherExpiry,
      signature: getBase58Decoder().decode(
        await authorizer.sign(Uint8Array.from(bytes)),
      ),
    };
  };
  const pair = async (
    index: number,
    base = index * 70,
    started = index * 100,
    disagree = false,
    cache?: { tokens: number; rate?: string; amount: number },
  ) => {
    const amount = cache?.amount ?? 70;
    const fee = (amount: number) =>
      BigInt(settlementShares(String(amount), PROTOCOL_FEE.bps).feeAtomic);
    const record = {
      ...f.record,
      requestId: (index + 1).toString(16).padStart(32, '0'),
      pricing: {
        ...f.record.pricing,
        network: MAINNET,
        asset: MAINNET_USDC,
        prices: {
          ...f.record.pricing.prices,
          ...(cache?.rate !== undefined && {
            cachedInputAtomicPerMtok: cache.rate,
          }),
        },
      },
      usage: {
        ...f.record.usage,
        ...(cache && { cachedInputTokens: cache.tokens }),
      },
      amountAtomic: String(amount),
      timing: { ...f.record.timing, receivedAt: through - day + started },
      channel: {
        ...f.record.channel,
        baseAtomic: String(base),
        cumulativeAtomic: String(base + amount),
      },
      feeAtomic: String(fee(base + amount) - fee(base)),
    };
    const buyer = paidBuyerRecord(record, await sellerReceiptDigestV2(record));
    if (disagree) buyer.observed.outputTokens = 9;
    return {
      seller: await signSellerReceiptV2(record, f.seller.sign),
      buyer: await signBuyerReceiptV2(buyer, f.buyer.sign),
    };
  };
  const split = async (start = 35, end = 105, started = 15) => {
    const original = await pair(0);
    const second = await pair(1, start, started);
    const channel: SplitReceiptChannel = {
      ...original.seller.record.channel,
      cumulativeAtomic: String(70 + end - start),
      gaps: [[String(start), String(end)]],
    };
    const record = {
      ...original.seller.record,
      ...splitReceiptAmounts(channel),
      channel,
      version: RECEIPT_V3.version,
    };
    const buyer = {
      ...original.buyer.record,
      version: RECEIPT_V3.version,
      sellerReceiptDigest: await sellerReceiptDigestV3(record),
    };
    const first = {
      seller: await signSellerReceiptV3(record, f.seller.sign),
      buyer: await signBuyerReceiptV3(buyer, f.buyer.sign),
    };
    return [first, second] as const;
  };
  const direct = async () => ({
    source: 'iroh',
    pin,
    expected: 2,
    voucher: await voucher(140),
    items: [await pair(1), await pair(0)],
  });
  const merchant = async (n = 2, ids: string[] = []) => {
    const price = { ...pin.prices, maxInputTokens: 128, maxOutputTokens: 64 };
    const usage = { input: 2, output: 8 };
    const approved = String(channelCost(price, usage));
    const amount = Number(approved) * n;
    const manifest = {
      channelId: pin.channel,
      baseAtomic: '0',
      lines: Array.from({ length: n }, (_, index) => ({
        requestId: ids[index] ?? randomUUID(),
        requestDigest: '34'.repeat(32),
        maxAtomic: '99',
      })),
    };
    const bill = {
      ...batchRequest(manifest),
      chargedAtomic: String(amount),
      cumulativeAtomic: String(amount),
    };
    const charges = manifest.lines.map((line) => ({
      requestId: line.requestId,
      chargedAtomic: approved,
    }));
    const captures = manifest.lines.map((line) => ({
      id: line.requestId,
      batch: bill.requestId,
      seller: pin.seller,
      model: pin.model,
      ...usage,
      inputRate: pin.prices.inputAtomicPerMtok,
      outputRate: pin.prices.outputAtomicPerMtok,
      cost: priceFor(price, usage),
      approved,
      cumulative: bill.cumulativeAtomic,
      deposit: '10000',
      resolved: through - day + 123,
    }));
    return {
      source: 'gateway',
      pin,
      expected: n,
      voucher: await voucher(amount),
      items: [{ manifest, invoice: { bill, charges }, captures }],
    };
  };
  const native = async (n = 2, ids: string[] = []) => {
    const prices = {
      inputAtomicPerMtok: '6730769',
      outputAtomicPerMtok: '6730769',
    };
    const amount = 70 * n;
    const items = await Promise.all(
      Array.from({ length: n }, async (_, index) => {
        const receipt = await pair(index);
        const managedRequestId = ids[index] ?? randomUUID();
        const {
          requestId,
          requestDigest: executionDigest,
          sellerNodeId,
        } = receipt.seller.record;
        const usage = { input: 2, output: 8 };
        const cost = priceFor(
          { ...prices, maxInputTokens: 500, maxOutputTokens: 100 },
          usage,
        );
        return {
          receipt,
          link: { requestId, managedRequestId, executionDigest, sellerNodeId },
          capture: {
            id: managedRequestId,
            batch: null,
            seller: pin.seller,
            model: pin.model,
            ...usage,
            inputRate: prices.inputAtomicPerMtok,
            outputRate: prices.outputAtomicPerMtok,
            cost,
            approved: '70',
            cumulative: String(70 * (index + 1)),
            deposit: '10000',
            resolved: through - day + index * 100 + 123,
          },
        };
      }),
    );
    return {
      source: 'gateway-iroh',
      pin: { ...pin, prices },
      expected: n,
      voucher: await voucher(amount),
      items,
    };
  };
  return { pin, voucher, pair, split, direct, merchant, native };
}
type Pin = ReturnType<typeof pilot>['pin'];
const instruction = (accounts: string[], data: Uint8Array) => ({
  programId: PROGRAM,
  accounts,
  data: base58Encode(data),
});
async function distributionFor(pin: Pin) {
  const splits = paymentSplits({
    payTo: pin.payTo,
    protocolFeeBps: PROTOCOL_FEE.bps,
    treasury: MAINNET_GYBLOS_TREASURY,
  });
  const ix = await distributeInstruction({
    channelId: pin.channel,
    payer: pin.payer,
    payee: pin.feePayer,
    rentPayer: pin.feePayer,
    mint: MAINNET_USDC,
    tokenProgram: TOKEN_PROGRAM_ADDRESS,
    network: MAINNET,
    splits,
  });
  return instruction(
    ix.accounts.map(({ address }) => address),
    ix.data,
  );
}
function settled(pin: Pin, amount: number, seal: boolean) {
  const bytes = Buffer.alloc(66);
  bytes.writeUInt16LE(16, 10);
  bytes.set(
    encodeVoucherMessageBytes({
      channelId: pin.channel,
      cumulativeAmount: BigInt(amount),
      expiresAt: 0n,
    }),
    16,
  );
  return [
    {
      programId: 'Ed25519SigVerify111111111111111111111111111',
      data: base58Encode(bytes),
      accounts: [],
    },
    seal
      ? instruction([pin.feePayer, pin.channel], Uint8Array.of(4, 1))
      : instruction([pin.channel], Uint8Array.of(2)),
  ];
}
export async function chain(
  pin: Pin,
  total = 140,
  closed = true,
  paid = true,
  options: {
    topUp?: number;
    missingVoucher?: boolean;
    payout?: number;
    sealAtWatermark?: boolean;
    externalCredit?: boolean;
    wrongInstruction?: boolean;
    closure?: 'immediate' | 'retained';
  } = {},
) {
  const open = Buffer.alloc(29);
  open[0] = 1;
  open.writeBigUInt64LE(10000n - BigInt(options.topUp ?? 0), 9);
  const distribute = await distributionFor(pin);
  const recipients = base58Decode(distribute.data).slice(
    CHAIN_LAYOUT.discriminatorBytes,
  );
  const start = instruction(
    [pin.payer, 'x', pin.feePayer, MAINNET_USDC, pin.authorizer, pin.channel],
    Buffer.concat([open, recipients]),
  );
  const events = [
    withSignature('open-' + pin.channel, plainTx('open', [start]), { slot: 1 }),
  ];
  if (options.topUp) {
    const top = Buffer.alloc(9);
    top[0] = 3;
    top.writeBigUInt64LE(BigInt(options.topUp), 1);
    const ix = instruction(
      [pin.payer, pin.channel, 'a', 'b', MAINNET_USDC],
      top,
    );
    events.unshift(withSignature('topup', plainTx('topup', [ix]), { slot: 2 }));
  }
  const transfer = settled(pin, total, closed && !options.sealAtWatermark);
  if (options.missingVoucher) transfer.shift();
  if (options.sealAtWatermark)
    transfer.push(
      instruction([pin.feePayer, pin.channel], Uint8Array.of(4, 0)),
    );
  const escrow = (owner: string, amount: string) => ({
    owner,
    mint: MAINNET_USDC,
    uiTokenAmount: { amount },
  });
  const shares = settlementShares(String(total), PROTOCOL_FEE.bps);
  const finalId = base58Encode(
    Buffer.concat([base58Decode(pin.channel), Buffer.alloc(32, 13)]),
  );
  const immediate = options.closure === 'immediate';
  const retained = options.closure === 'retained';
  const release = [
    { owner: pin.payer, amount: String(10000 - total) },
    {
      owner: paid ? pin.payTo : receiptAddress(6),
      amount: shares.sellerAtomic,
    },
    { owner: MAINNET_GYBLOS_TREASURY, amount: shares.feeAtomic },
  ];
  const balances = {
    preTokenBalances: [escrow(pin.channel, '10000')],
    postTokenBalances: release.map(({ owner, amount }) =>
      escrow(
        options.externalCredit && owner === receiptAddress(6)
          ? pin.payTo
          : owner,
        amount,
      ),
    ),
  };
  if (total) {
    const value = plainTx(
      finalId,
      [...transfer, ...(closed ? [distribute] : [])],
      closed
        ? {
            ...balances,
            ...(immediate && { preBalances: [100], postBalances: [0] }),
          }
        : {},
    );
    const message = {
      ...value.transaction.message,
      accountKeys: immediate ? [{ pubkey: pin.channel }] : [],
    };
    events.unshift(
      withSignature(
        finalId,
        { ...value, transaction: { ...value.transaction, message } },
        { slot: 2 },
      ),
    );
  }
  const data = Buffer.alloc(CHAIN_LAYOUT.channelAccountBytes);
  data.writeBigUInt64LE(10000n, CHAIN_LAYOUT.channelDepositAt);
  data.writeBigUInt64LE(BigInt(total), CHAIN_LAYOUT.channelSettledAt);
  data.writeBigUInt64LE(
    BigInt(options.payout ?? (retained ? total : 0)),
    CHAIN_LAYOUT.channelPayoutAt,
  );
  if (retained)
    data[CHAIN_LAYOUT.channelStatusAt] =
      UPTO_CHANNEL_ACCOUNT.statuses.DISTRIBUTED;
  if (closed && !immediate && !retained)
    events.unshift(
      withSignature(
        'closed-' + pin.channel,
        plainTx('closed', [instruction([pin.channel], Uint8Array.of(9))]),
        { slot: 3 },
      ),
    );
  const { rpc: parsed, calls } = fakeChainRpc(events, {
    [pin.channel]:
      closed && !retained
        ? null
        : { owner: PROGRAM, data: data.toString('base64') },
  });
  const rpc = {
    ...parsed,
    async transaction(signature: string, encoding = 'jsonParsed') {
      if (encoding !== 'json' || signature !== finalId)
        return parsed.transaction(signature);
      return distribution({
        channel: pin.channel,
        signature,
        payouts: release,
        balances,
        instructions: [...transfer, distribute],
        wrongInstruction: options.wrongInstruction,
        forwardTo: options.externalCredit ? pin.payTo : undefined,
      });
    },
  };
  return { rpc, calls, events };
}
