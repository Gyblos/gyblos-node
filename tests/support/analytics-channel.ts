import { randomUUID } from 'node:crypto';

import { getBase58Decoder } from '@solana/kit';
import { encodeVoucherMessageBytes } from '@x402/svm';

import {
  MAINNET,
  MAINNET_GYBLOS_TREASURY,
  MAINNET_USDC,
  PROTOCOL_FEE,
} from '@gyblos/config/network';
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
  ) => {
    const fee = (amount: number) =>
      BigInt(settlementShares(String(amount), PROTOCOL_FEE.bps).feeAtomic);
    const record = {
      ...f.record,
      requestId: (index + 1).toString(16).padStart(32, '0'),
      pricing: { ...f.record.pricing, network: MAINNET, asset: MAINNET_USDC },
      timing: { ...f.record.timing, receivedAt: through - day + started },
      channel: {
        ...f.record.channel,
        baseAtomic: String(base),
        cumulativeAtomic: String(base + 70),
      },
      feeAtomic: String(fee(base + 70) - fee(base)),
    };
    const buyer = paidBuyerRecord(record, await sellerReceiptDigestV2(record));
    if (disagree) buyer.observed.outputTokens = 9;
    return {
      seller: await signSellerReceiptV2(record, f.seller.sign),
      buyer: await signBuyerReceiptV2(buyer, f.buyer.sign),
    };
  };
  const direct = async () => ({
    source: 'iroh',
    pin,
    expected: 2,
    voucher: await voucher(140),
    items: [await pair(1), await pair(0)],
  });
  const merchant = async (n = 2) => {
    const price = { ...pin.prices, maxInputTokens: 128, maxOutputTokens: 64 };
    const usage = { input: 2, output: 8 };
    const approved = String(channelCost(price, usage));
    const amount = Number(approved) * n;
    const manifest = {
      channelId: pin.channel,
      baseAtomic: '0',
      lines: Array.from({ length: n }, () => ({
        requestId: randomUUID(),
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
  return { pin, voucher, pair, direct, merchant };
}
type Pin = ReturnType<typeof pilot>['pin'];
const instruction = (accounts: string[], data: Uint8Array) => ({
  programId: PROGRAM,
  accounts,
  data: base58Encode(data),
});
function recipients(pin: Pin) {
  const splits = paymentSplits({
    payTo: pin.payTo,
    protocolFeeBps: PROTOCOL_FEE.bps,
    treasury: MAINNET_GYBLOS_TREASURY,
  });
  const bytes = Buffer.alloc(4 + 34 * splits.length);
  bytes.writeUInt32LE(splits.length);
  for (const [index, row] of splits.entries()) {
    bytes.set(base58Decode(row.recipient), 4 + index * 34);
    bytes.writeUInt16LE(row.bps, 36 + index * 34);
  }
  return bytes;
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
export function chain(pin: Pin, total = 140, closed = true, paid = true) {
  const open = Buffer.alloc(29);
  open[0] = 1;
  open.writeBigUInt64LE(10000n, 9);
  const start = instruction(
    [pin.payer, 'x', pin.feePayer, MAINNET_USDC, pin.authorizer, pin.channel],
    Buffer.concat([open, recipients(pin)]),
  );
  const events = [withSignature('open', plainTx('open', [start]), { slot: 1 })];
  const escrow = (owner: string, amount: string) => ({
    owner,
    mint: MAINNET_USDC,
    uiTokenAmount: { amount },
  });
  const shares = settlementShares(String(total), PROTOCOL_FEE.bps);
  const distribute = instruction(
    [pin.channel, pin.payer, 'a', 'b', 'c', 'd', 'e', MAINNET_USDC],
    Buffer.concat([Buffer.of(7), recipients(pin)]),
  );
  if (total)
    events.unshift(
      withSignature(
        'final',
        plainTx(
          'final',
          [...settled(pin, total, closed), ...(closed ? [distribute] : [])],
          closed
            ? {
                preTokenBalances: [escrow(pin.channel, '10000')],
                postTokenBalances: [
                  escrow(pin.payer, String(10000 - total)),
                  escrow(
                    paid ? pin.payTo : receiptAddress(6),
                    shares.sellerAtomic,
                  ),
                  escrow(MAINNET_GYBLOS_TREASURY, shares.feeAtomic),
                ],
              }
            : {},
        ),
        { slot: 2 },
      ),
    );
  const data = Buffer.alloc(CHAIN_LAYOUT.channelAccountBytes);
  data.writeBigUInt64LE(10000n, CHAIN_LAYOUT.channelDepositAt);
  data.writeBigUInt64LE(BigInt(total), CHAIN_LAYOUT.channelSettledAt);
  if (closed)
    events.unshift(
      withSignature(
        'closed',
        plainTx('closed', [instruction([pin.channel], Uint8Array.of(9))]),
        { slot: 3 },
      ),
    );
  const { rpc, calls } = fakeChainRpc(events, {
    [pin.channel]: closed
      ? null
      : { owner: PROGRAM, data: data.toString('base64') },
  });
  return { rpc, calls, events };
}
