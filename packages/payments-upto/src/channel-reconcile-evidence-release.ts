import { isSignature } from '@solana/kit';
import {
  parseUptoWithdrawalAttempt,
  UPTO_CHANNEL_ACCOUNT,
  type UptoEscrowRelease,
} from 'x402-upto-metered';

import { TOKEN_PROGRAM_ADDRESS } from '@gyblos/config/solana-programs';
import { controlObject } from '@gyblos/protocol/control-validation';
import { settlementShares } from '@gyblos/protocol/payment-binding';
import {
  SESSION_CODES,
  sessionFail,
  type PaymentSessionTerms,
  type SessionSettlement,
} from '@gyblos/protocol/payment-session';

import { confirmedDeposit } from './batch-session-deposit';
import { writeBatchScanCheckpoint } from './batch-session-scan';
import type { BatchRecord } from './batch-session-types';
import { beforeAbort } from './buyer-observation-rpc';
import type {
  channel,
  context,
  ObserverState,
} from './channel-reconcile-evidence-observer';
import type { EvidenceReader } from './channel-reconcile-evidence-reader';
import { holdsFunds } from './channel-reconcile-evidence-reuse';
import {
  BATCH_BUYER_CHECKPOINTS,
  BUYER_OBSERVATION,
  SELLER_CLOSE_KEYS,
  SELLER_FINISHED,
  SELLER_SETTLED,
} from './constants';

type Current = Awaited<ReturnType<typeof context>>;

function withdrawalSignature(record: BatchRecord): string | undefined {
  const saved = record.pending[BATCH_BUYER_CHECKPOINTS.WITHDRAWAL];
  if (!saved) return undefined;
  try {
    const { attempt } = controlObject(JSON.parse(saved), ['attempt', 'wire']);
    return parseUptoWithdrawalAttempt(attempt).transaction;
  } catch {
    return undefined;
  }
}

const signedTotal = ({ channelId, cumulativeAtomic, terms }: BatchRecord) =>
  `${terms.network}:${channelId}:${cumulativeAtomic}`;

function paidToSeller(record: BatchRecord, transaction: string) {
  const { pending } = record;
  const total = signedTotal(record);
  return SELLER_CLOSE_KEYS.some((intent) =>
    [`${intent}:${total}`, `${intent}:${total}:completed`].some(
      (saved) => pending[saved] === transaction,
    ),
  );
}

function ownSignatures(record: BatchRecord): string[] {
  const { network } = record.terms;
  const closes = [...SELLER_CLOSE_KEYS, SELLER_FINISHED].map(
    (key) => `${key}:${network}:${record.channelId}:`,
  );
  const found = [
    record.settlement?.transaction,
    withdrawalSignature(record),
    ...Object.entries(record.pending)
      .filter(([key]) => closes.some((close) => key.startsWith(close)))
      .map(([, value]) => value),
  ];
  return [
    ...new Set(
      found.filter(
        (value): value is string =>
          typeof value === 'string' && isSignature(value),
      ),
    ),
  ];
}

type Account = NonNullable<Awaited<ReturnType<typeof channel>>>;

function chargeOf(
  record: BatchRecord,
  transaction: string,
  released: UptoEscrowRelease,
): bigint | undefined {
  const { terms, settlement } = record;
  const signed = BigInt(record.cumulativeAtomic);
  const deposit = BigInt(confirmedDeposit(record));
  const kept = deposit - released.payerAtomic;
  const refunded = released.payerAtomic > 0n;
  if (refunded && kept >= signed) return kept;
  if (paidToSeller(record, transaction)) return signed;
  const settled = record.pending[`${SELLER_SETTLED}:${signedTotal(record)}`];
  if (settled !== undefined) return BigInt(settled);
  if (settlement?.transaction === transaction)
    return BigInt(settlement.chargedAtomic);
  const paid = released.sellerAtomic + released.feeAtomic;
  const shares = (charge: bigint) =>
    settlementShares(String(charge), terms.protocolFeeBps);
  const covered = (charge: bigint) =>
    released.sellerAtomic >= BigInt(shares(charge).sellerAtomic) &&
    released.feeAtomic >= BigInt(shares(charge).feeAtomic);
  if (released.sellerAtomic > BigInt(shares(signed).sellerAtomic)) {
    const above = [kept, paid].find(
      (charge) => charge > signed && covered(charge),
    );
    if (above !== undefined) return above;
  }
  if (covered(signed)) return signed;
  if (!refunded && !released.payerAccount) return undefined;
  const possible = [
    ...(refunded || signed >= deposit ? [kept] : []),
    ...(covered(paid) ? [paid] : []),
  ].filter((charge) => charge >= 0n && charge <= signed);
  return possible.reduce<bigint | undefined>(
    (largest, charge) =>
      largest === undefined || charge > largest ? charge : largest,
    undefined,
  );
}

const readTransfer = (
  { reader, record: { terms, channelId } }: Current,
  transaction: string,
) => readChannelTransfer(reader, { channelId, terms, transaction });

export function readChannelTransfer(
  reader: EvidenceReader,
  {
    channelId,
    terms,
    transaction,
  }: { channelId: string; terms: PaymentSessionTerms; transaction: string },
) {
  return beforeAbort(reader.signal, () =>
    reader.receipts.transfer({
      transaction,
      channelId,
      mint: terms.mint,
      tokenProgram: TOKEN_PROGRAM_ADDRESS,
      payer: terms.buyer,
      payTo: terms.payTo,
      treasury: terms.treasury,
      expectedSuccess: true,
    }),
  );
}

interface Release {
  transaction: string;
  released: UptoEscrowRelease;
}

async function releaseIn(
  current: Current,
  transaction: string,
): Promise<Release | undefined> {
  const { released } = await readTransfer(current, transaction);
  return released && { transaction, released };
}

async function firstRelease(current: Current, transactions: string[]) {
  for (const transaction of transactions) {
    const found = await releaseIn(current, transaction).catch(() => undefined);
    if (found) return found;
  }
  return undefined;
}

const ownRelease = (current: Current) =>
  firstRelease(current, ownSignatures(current.record));

async function newestRelease(current: Current) {
  const { reader, record, signal, tip } = current;
  const { signatures } = await beforeAbort(signal, () =>
    reader.history.signatures(record.channelId, tip.slot, undefined, 1),
  );
  return firstRelease(
    current,
    signatures.slice(-BUYER_OBSERVATION.maxOpeningReads).reverse(),
  );
}

const refundLost = (
  released: UptoEscrowRelease | undefined,
  deposit: bigint,
  charged: bigint,
) =>
  charged < deposit && (released?.absentPayerAtomic ?? 0n) >= deposit
    ? { refundLost: true as const }
    : undefined;

interface Found {
  settlement: SessionSettlement;
  unread?: boolean;
}

async function distributed(
  state: ObserverState,
  current: Current,
  account: Account,
): Promise<Found> {
  const charged = account.settlement.settled;
  const refund = account.deposit - charged;
  const { close, waited }: Search =
    refund > 0n
      ? await search(state, current, account)
      : {
          close:
            (await ownRelease(current)) ??
            (await newestRelease(current).catch(() => undefined)),
        };
  const returned = close?.released.payerAtomic;
  if (returned && returned !== refund)
    return sessionFail(SESSION_CODES.UNVERIFIED);
  return {
    settlement: {
      channelId: current.record.channelId,
      chargedAtomic: String(charged),
      refundedAtomic: !returned && refund > 0n ? null : String(refund),
      transaction: close?.transaction ?? null,
      ...(account.payerWithdrawnAt
        ? undefined
        : refundLost(close?.released, account.deposit, charged)),
    },
    unread: refund > 0n && !close && !waited,
  };
}

function deletedAmounts(
  record: BatchRecord,
  close: Release | undefined,
): Omit<SessionSettlement, 'channelId' | 'transaction'> {
  const charged = close && chargeOf(record, close.transaction, close.released);
  if (!close || charged === undefined)
    return {
      chargedAtomic: record.cumulativeAtomic,
      refundedAtomic: null,
      unproven: true,
    };
  const { payerAtomic } = close.released;
  const deposit = BigInt(confirmedDeposit(record));
  const everything = charged + payerAtomic >= deposit;
  return {
    chargedAtomic: String(charged),
    refundedAtomic: everything ? String(payerAtomic) : null,
    ...refundLost(close.released, deposit, charged),
  };
}

const lastOpeningSlot = ({ opening }: BatchRecord) =>
  BigInt(opening!.channelConfig.openSlot) +
  BigInt(UPTO_CHANNEL_ACCOUNT.openSlotWindow);

const usedOpen = ({ cumulativeAtomic, pending }: BatchRecord) =>
  cumulativeAtomic !== '0' && !pending[BATCH_BUYER_CHECKPOINTS.OPENING_SENT];

interface Scan {
  close?: Release;
  closeBefore?: string | null;
  stalled?: boolean;
  failed?: { error: unknown };
}

async function scannedRelease(current: Current): Promise<Scan> {
  const { checkpoint, reader, record, signal, tip } = current;
  const started = checkpoint?.closeBefore ?? null;
  let closeBefore = started;
  let failed: Scan['failed'];
  let read = false;
  const stopped = () =>
    read || !failed
      ? { closeBefore, stalled: closeBefore === started }
      : { closeBefore: started, stalled: true, failed };
  try {
    const page = await beforeAbort(signal, () =>
      reader.history.signatures(
        record.channelId,
        tip.slot,
        undefined,
        1,
        started ?? undefined,
      ),
    );
    for (const transaction of page.signatures.reverse()) {
      if (!reader.spare()) return stopped();
      try {
        const close = await releaseIn(current, transaction);
        if (close) return { close };
        read = true;
      } catch (error) {
        failed ??= { error };
        if (signal.aborted) return stopped();
      }
      closeBefore = transaction;
    }
    if (failed && !read) return stopped();
    return page.complete
      ? { closeBefore: null, stalled: true }
      : { closeBefore: page.oldest ?? null, stalled: false };
  } catch (error) {
    return { closeBefore: started, stalled: true, failed: { error } };
  }
}

interface Search {
  close?: Release;
  waited?: boolean;
  failed?: Scan['failed'];
}

async function search(
  state: ObserverState,
  current: Current,
  account?: Account,
): Promise<Search> {
  const { checkpoint, proof, reader, record, tip } = current;
  const own = await ownRelease(current);
  if (own) return { close: own };
  const { close, closeBefore, stalled, failed } = await scannedRelease(current);
  if (close) return { close };
  const waiting = !!account || !!stalled;
  const since = checkpoint?.stalledSlot;
  const stalledSlot =
    since && BigInt(since) <= tip.slot
      ? since
      : since || waiting
        ? String(tip.slot)
        : null;
  await writeBatchScanCheckpoint(
    state.options.paths,
    state.terms,
    record.channelId,
    {
      scannedThrough: checkpoint?.scannedThrough ?? null,
      openingTransaction:
        proof.fresh() ?? checkpoint?.openingTransaction ?? null,
      stalledSlot,
      closeBefore: closeBefore ?? null,
    },
  );
  const waited =
    waiting &&
    stalledSlot !== null &&
    tip.slot - BigInt(stalledSlot) >
      (account && !reader.failed()
        ? BUYER_OBSERVATION.refundReadSlots
        : UPTO_CHANNEL_ACCOUNT.openSlotWindow);
  return { waited, failed };
}

async function deleted(
  state: ObserverState,
  current: Current,
  opened: () => Promise<boolean>,
): Promise<Found | undefined> {
  const { record, tip } = current;
  if (tip.slot <= lastOpeningSlot(record)) return undefined;
  const { close, waited, failed } = await search(state, current);
  if (!close) {
    if (!waited) {
      if (failed) throw failed.error;
      return undefined;
    }
    if (!usedOpen(record) && !(await opened())) return undefined;
  }
  return {
    settlement: {
      channelId: record.channelId,
      ...deletedAmounts(record, close),
      transaction: close?.transaction ?? null,
    },
  };
}

export async function settlement(
  state: ObserverState,
  current: Current,
  account: Account | undefined,
  opened: () => Promise<boolean>,
): Promise<Found | undefined> {
  if (holdsFunds(account?.status)) return undefined;
  const found = await (account
    ? distributed(state, current, account)
    : deleted(state, current, opened));
  current.signal.throwIfAborted();
  return found;
}
