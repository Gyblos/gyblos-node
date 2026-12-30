import {
  CHANNEL_PROGRAM,
  MAINNET_GYBLOS_TREASURY,
  MAINNET_USDC,
  PROTOCOL_FEE,
} from '@gyblos/config/network';
import { record } from '@gyblos/gateway/contract';
import { base58Decode } from '@gyblos/metrics-collector/chain/base58';
import { channelState } from '@gyblos/metrics-collector/chain/channel-account';
import {
  decodeTransaction,
  type ChainInstruction,
  type ChainTransaction,
} from '@gyblos/metrics-collector/chain/decode';
import type { ChainRpc } from '@gyblos/metrics-collector/chain/rpc';
import {
  CHAIN_CHANNEL_CLOSED,
  CHAIN_CHANNEL_DISTRIBUTED,
  CHAIN_CHANNEL_STATUSES,
  CHAIN_LAYOUT,
  CHAIN_INSTRUCTIONS as KIND,
} from '@gyblos/metrics-collector/constants';
import {
  paymentSplits,
  settlementShares,
} from '@gyblos/protocol/payment-binding';

import { BOUNDS, ERRORS, PAYOUT } from './constants';
import type { Evidence } from './evidence';
import type { Pin } from './inputs';
import { escrowPayout } from './release';

function missing(): never {
  throw Error(ERRORS.UNAVAILABLE);
}
function splits(pin: Pin, ix: ChainInstruction) {
  const expected = paymentSplits({
    payTo: pin.payTo,
    treasury: MAINNET_GYBLOS_TREASURY,
    protocolFeeBps: PROTOCOL_FEE.bps,
  });
  const to = ix.recipients;
  return (
    to &&
    to.length === expected.length &&
    expected.every(
      (row, i) => row.recipient === to[i]?.owner && row.bps === to[i]?.bps,
    )
  );
}
function initial() {
  return {
    deposit: 0n,
    settled: 0n,
    delivered: 0n,
    refund: 0n,
    fees: 0n,
    deallocated: false,
    sealed: false,
    reclaimed: false,
    distributed: false,
  };
}
type Status = ReturnType<typeof initial>;
async function distribute(
  s: Status,
  tx: ChainTransaction,
  ix: ChainInstruction,
  pin: Pin,
  rpc: ChainRpc,
  raw: unknown,
) {
  if (
    s.distributed ||
    !s.sealed ||
    !splits(pin, ix) ||
    tx.instructions.some((row) => row.channel !== pin.channel) ||
    tx.instructions.filter((row) => row.kind === KIND.DISTRIBUTE).length !== 1
  )
    missing();
  const release = await escrowPayout(
    rpc,
    {
      signature: tx.signature,
      slot: tx.slot,
      index: ix.index,
      data: instructionData(raw, ix.index),
    },
    pin,
  );
  s.delivered = release.sellerAtomic;
  s.fees = release.feeAtomic;
  s.refund = release.payerAtomic;
  s.deallocated = tx.zeroedAccounts.includes(pin.channel);
  s.distributed = true;
}
function advance(s: Status, ix: ChainInstruction, pin: Pin) {
  const { kind, amountAtomic, cumulativeAtomic } = ix;
  if (
    s.reclaimed ||
    s.deallocated ||
    (ix.mint !== null && ix.mint !== MAINNET_USDC) ||
    (ix.payer !== null && ix.payer !== pin.payer) ||
    (ix.payee !== null && ix.payee !== pin.feePayer)
  )
    missing();
  if (kind === KIND.OPEN) {
    if (
      s.deposit ||
      !amountAtomic ||
      ix.authorizedSigner !== pin.authorizer ||
      !splits(pin, ix)
    )
      missing();
    s.deposit = amountAtomic;
    return;
  }
  if (!s.deposit) missing();
  if (kind === KIND.TOP_UP) {
    if (!amountAtomic || s.sealed) missing();
    s.deposit += amountAtomic;
  }
  if (kind === KIND.SETTLE || kind === KIND.SETTLE_AND_SEAL) {
    if (s.sealed || (kind === KIND.SETTLE && cumulativeAtomic === null))
      missing();
    if (cumulativeAtomic !== null) {
      if (cumulativeAtomic < s.settled || cumulativeAtomic > s.deposit)
        missing();
      s.settled = cumulativeAtomic;
    }
  }
  if (kind === KIND.SETTLE_AND_SEAL || kind === KIND.SEAL) s.sealed = true;
  if (kind === KIND.RECLAIM) s.reclaimed = true;
}
function instructionData(value: unknown, index: number) {
  if (
    !record(value) ||
    !record(value.transaction) ||
    !record(value.transaction.message)
  )
    missing();
  const { instructions } = value.transaction.message;
  if (!Array.isArray(instructions)) missing();
  const ix: unknown = instructions[index];
  if (!record(ix) || typeof ix.data !== 'string') missing();
  return ix.data;
}

async function history(pin: Pin, rpc: ChainRpc) {
  const rows = await rpc.signatures(pin.channel, {});
  if (
    !rows.length ||
    rows.length > BOUNDS.history ||
    new Set(rows.map((row) => row.signature)).size !== rows.length
  )
    missing();
  const state = initial();
  let last = 0;
  for (const entry of [...rows].reverse()) {
    if (entry.failed) continue;
    const raw = await rpc.transaction(entry.signature);
    const tx = decodeTransaction(raw, CHANNEL_PROGRAM);
    if (
      tx.signature !== entry.signature ||
      tx.slot !== entry.slot ||
      tx.slot < last ||
      tx.failed ||
      tx.undecodable
    )
      missing();
    last = tx.slot;
    for (const ix of tx.instructions) {
      if (ix.channel !== pin.channel) continue;
      if (
        ix.kind === KIND.SETTLE_AND_SEAL &&
        ix.cumulativeAtomic === null &&
        base58Decode(instructionData(raw, ix.index))[
          CHAIN_LAYOUT.discriminatorBytes
        ] !== 0
      )
        missing();
      advance(state, ix, pin);
      if (ix.kind === KIND.DISTRIBUTE)
        await distribute(state, tx, ix, pin, rpc, raw);
    }
  }
  const [account] = await rpc.accounts([pin.channel]);
  if (account === undefined || !state.deposit) missing();
  const live = channelState(account, CHANNEL_PROGRAM);
  if (live.status === CHAIN_CHANNEL_CLOSED) {
    if (
      (!state.reclaimed && !state.deallocated) ||
      !state.distributed ||
      !state.sealed
    )
      missing();
  } else if (
    state.reclaimed ||
    state.deallocated ||
    live.depositAtomic !== state.deposit ||
    live.settledAtomic !== state.settled ||
    live.payoutAtomic !== (state.distributed ? state.settled : 0n) ||
    state.sealed !==
      (live.status === CHAIN_CHANNEL_STATUSES[1] ||
        live.status === CHAIN_CHANNEL_DISTRIBUTED) ||
    (live.status === CHAIN_CHANNEL_DISTRIBUTED) !== state.distributed
  )
    missing();
  const again = await rpc.signatures(pin.channel, {});
  if (
    again.length !== rows.length ||
    again.some(
      (row, i) =>
        row.signature !== rows[i]?.signature ||
        row.slot !== rows[i]?.slot ||
        row.failed !== rows[i]?.failed,
    )
  )
    missing();
  return state;
}

export async function finalized(evidence: Evidence, rpc: ChainRpc) {
  const s = await history(evidence.pin, rpc);
  if (
    s.settled > evidence.amount ||
    s.deposit < evidence.amount ||
    evidence.lines.some(
      (line) =>
        line.capture &&
        (BigInt(line.capture.deposit) > s.deposit ||
          (line.capture.batch !== null &&
            line.base < s.settled &&
            line.end > s.settled)),
    )
  )
    missing();
  const shares = settlementShares(String(s.settled), PROTOCOL_FEE.bps);
  const broken =
    (s.sealed && s.settled !== evidence.amount) ||
    (s.distributed &&
      (s.refund !== s.deposit - s.settled ||
        s.delivered !== BigInt(shares.sellerAtomic) ||
        s.fees !== BigInt(shares.feeAtomic)));
  return {
    ...s,
    payout: broken
      ? PAYOUT.MISMATCH
      : s.distributed
        ? PAYOUT.MATCHED
        : PAYOUT.PENDING,
  };
}
export type Finality = Awaited<ReturnType<typeof finalized>>;
