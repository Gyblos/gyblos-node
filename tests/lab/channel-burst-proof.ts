import {
  batchError,
  type BatchChannelCode,
} from '@gyblos/protocol/batch-channel';
import { PAID_EXECUTION_CODES } from '@gyblos/protocol/paid/constants';
import {
  SESSION_CODES,
  type SessionSnapshot,
} from '@gyblos/protocol/payment-session';
import type {
  SessionBlockBuyer,
  SessionBlockSeller,
} from '@gyblos/protocol/session-blocks';
import { BatchClientError } from '@gyblos/transport-iroh/batch-client';

import { launchTimings } from './channel-benchmark-stats';

type Stage =
  | 'beginBlocks'
  | 'reserveBlocks'
  | 'checkpoint'
  | 'approveBlock'
  | 'acceptBlock'
  | 'acknowledgeBlock'
  | 'releaseBlocks'
  | 'releaseUnbilled'
  | 'stopAtPrefix'
  | 'releaseDeclined';
interface Block {
  index: number;
  terminal: boolean;
  bill: { requestId: string; chargedAtomic: string };
}
interface Mark {
  index: number;
  terminal: boolean;
  amount: number;
}
interface Trace {
  max: number;
  done: Partial<Record<Stage, Mark>>;
  failed?: { stage: Stage; code: BatchChannelCode };
  pending: Set<Stage>;
}
type Totals = Pick<SessionSnapshot, 'cumulativeAtomic' | 'reservedAtomic'>;

const allowed = new Set([
  ...Object.values(SESSION_CODES),
  ...Object.values(PAID_EXECUTION_CODES),
]);
function safeCode(error: unknown) {
  const code = batchError(error).code;
  return allowed.has(code) ? code : PAID_EXECUTION_CODES.INTERNAL;
}

function classify(
  trace: Trace,
  result: PromiseSettledResult<unknown> | undefined,
) {
  const { done, failed, max, pending } = trace;
  const error: unknown =
    result?.status === 'rejected' ? result.reason : undefined;
  const transport =
    error instanceof BatchClientError
      ? error.remote
        ? 'remote'
        : error.sent
          ? 'sent'
          : 'unsent'
      : undefined;
  const signed = done.approveBlock?.amount ?? 0;
  const accepted = done.acceptBlock?.amount ?? 0;
  const acknowledged = done.acknowledgeBlock?.amount ?? 0;
  const buyerClosed =
    done.acknowledgeBlock?.terminal ||
    done.stopAtPrefix ||
    done.releaseDeclined;
  const sellerClosed =
    done.acceptBlock?.terminal ||
    done.releaseUnbilled ||
    (done.releaseBlocks &&
      done.acceptBlock &&
      done.acceptBlock.index === done.checkpoint?.index);
  return {
    outcome: !result
      ? 'notStarted'
      : result.status === 'fulfilled'
        ? 'completed'
        : safeCode(error),
    transport,
    failed,
    pending: [...pending],
    buyerHold: !!done.beginBlocks,
    sellerHold: !!done.reserveBlocks,
    checkpoint: done.checkpoint?.amount ?? 0,
    signed,
    accepted,
    acknowledged,
    terminal: !!done.checkpoint?.terminal,
    buyerStop: !!done.stopAtPrefix,
    buyerDecline: !!done.releaseDeclined,
    sellerRelease: !!done.releaseBlocks,
    sellerUnbilled: !!done.releaseUnbilled,
    buyerReserved: done.beginBlocks && !buyerClosed ? max - signed : 0,
    sellerReserved: done.reserveBlocks && !sellerClosed ? max - accepted : 0,
    uncertain:
      pending.size > 0 ||
      failed?.stage === 'approveBlock' ||
      failed?.stage === 'acceptBlock' ||
      failed?.stage === 'acknowledgeBlock',
  };
}

function balance(snapshot: Totals, approved: number, reserved: number) {
  const approvedGap = Number(snapshot.cumulativeAtomic) - approved;
  const reservedGap = Number(snapshot.reservedAtomic) - reserved;
  return { approved, reserved, approvedGap, reservedGap };
}

export function burstProof(
  quotes: readonly { offer: { requestId: string; maxAtomic: string } }[],
) {
  const records = new Map<string, Trace>();
  let issued = 0;
  function register({ offer }: (typeof quotes)[number]) {
    issued++;
    records.set(offer.requestId, {
      max: Number(offer.maxAtomic),
      done: {},
      pending: new Set(),
    });
  }
  for (const quote of quotes) register(quote);
  let unknown = 0;
  function observe<T>(stage: Stage, subject: string | Block, task: Promise<T>) {
    const trace = records.get(
      typeof subject === 'string' ? subject : subject.bill.requestId,
    );
    if (!trace) {
      unknown++;
      return task;
    }
    const mark =
      typeof subject === 'string'
        ? { index: -1, terminal: false, amount: 0 }
        : {
            index: subject.index,
            terminal: subject.terminal,
            amount: Number(subject.bill.chargedAtomic),
          };
    trace.pending.add(stage);
    void task.then(
      (value) => {
        trace.pending.delete(stage);
        if (value !== false) trace.done[stage] = mark;
      },
      (error: unknown) => {
        trace.pending.delete(stage);
        trace.failed ??= { stage, code: safeCode(error) };
      },
    );
    return task;
  }
  function report(
    results: readonly PromiseSettledResult<unknown>[],
    base: number,
    buyerSnapshot: Totals,
    sellerSnapshot: Totals,
    expectedCharges?: readonly number[],
  ) {
    const groups = new Map<
      string,
      ReturnType<typeof classify> & { count: number }
    >();
    let signed = base;
    let accepted = base;
    let buyerHeld = 0;
    let sellerHeld = 0;
    let index = 0;
    let exact =
      !expectedCharges ||
      (expectedCharges.length === records.size &&
        results.length === records.size);
    for (const trace of records.values()) {
      const row = classify(trace, results[index]);
      if (expectedCharges) {
        const expected = expectedCharges[index];
        const { checkpoint, approveBlock, acceptBlock, acknowledgeBlock } =
          trace.done;
        exact &&=
          row.outcome === 'completed' &&
          !trace.failed &&
          row.buyerHold &&
          row.sellerHold &&
          [checkpoint, approveBlock, acceptBlock, acknowledgeBlock].every(
            (step) =>
              step?.terminal &&
              step.index === checkpoint?.index &&
              step.amount === expected,
          );
      }
      index++;
      signed += row.signed;
      accepted += row.accepted;
      buyerHeld += row.buyerReserved;
      sellerHeld += row.sellerReserved;
      const key = JSON.stringify(row);
      const prior = groups.get(key);
      if (prior) prior.count++;
      else groups.set(key, { ...row, count: 1 });
    }
    const buyer = balance(buyerSnapshot, signed, buyerHeld);
    const seller = balance(sellerSnapshot, accepted, sellerHeld);
    const rows = [...groups.values()];
    const matches =
      exact &&
      unknown === 0 &&
      records.size === issued &&
      rows.every((row) => !row.uncertain) &&
      [buyer, seller].every(
        (side) => side.approvedGap === 0 && side.reservedGap === 0,
      );
    return { base, buyer, seller, unknown, matches, groups: rows };
  }
  return { observe, report, register };
}

export function traceLaunch(
  f: { buyer: SessionBlockBuyer; seller(): SessionBlockSeller },
  quotes: Parameters<typeof burstProof>[0],
) {
  const { observe, report, register } = burstProof(quotes);
  const timing = launchTimings(() => performance.now());
  const { buyer } = f;
  const seller = f.seller();
  const {
    open: buyerOpen,
    beginBlocks,
    approveBlock,
    acknowledgeBlock,
  } = buyer;
  const { open: sellerOpen, reserveBlocks, checkpoint, acceptBlock } = seller;
  buyer.open = (...args) => timing.buyerOpen(() => buyerOpen(...args));
  seller.open = (...args) => timing.sellerOpen(() => sellerOpen(...args));
  buyer.beginBlocks = (...args) =>
    observe(
      'beginBlocks',
      args[0].requestId,
      timing.buyerHold(() => beginBlocks(...args)),
    );
  seller.reserveBlocks = (...args) =>
    observe(
      'reserveBlocks',
      args[0].requestId,
      timing.sellerHold(() => reserveBlocks(...args)),
    );
  seller.checkpoint = (...args) =>
    observe(
      'checkpoint',
      args[0],
      timing.checkpoint(() => checkpoint(...args)),
    );
  buyer.approveBlock = (...args) =>
    observe('approveBlock', args[0], approveBlock(...args));
  seller.acceptBlock = (...args) =>
    observe('acceptBlock', args[0], acceptBlock(...args));
  buyer.acknowledgeBlock = (...args) =>
    observe('acknowledgeBlock', args[0], acknowledgeBlock(...args));
  const { releaseDeclined, releaseDeclinedTogether, stopAtPrefix } = buyer;
  const { releaseUnbilled, releaseBlocks } = seller;
  if (releaseDeclined)
    buyer.releaseDeclined = (...args) =>
      observe(
        'releaseDeclined',
        args[1].requestId,
        timing.buyerDecline(() => releaseDeclined(...args)),
      );
  if (releaseDeclinedTogether)
    buyer.releaseDeclinedTogether = async (proofs) => {
      const write = timing.buyerDecline(() => releaseDeclinedTogether(proofs));
      await Promise.all(
        proofs.map(({ request }) =>
          observe('releaseDeclined', request.requestId, write),
        ),
      );
    };
  if (stopAtPrefix)
    buyer.stopAtPrefix = (...args) =>
      observe(
        'stopAtPrefix',
        args[0],
        timing.buyerStop(() => stopAtPrefix(...args)),
      );
  if (releaseUnbilled)
    seller.releaseUnbilled = (...args) =>
      observe(
        'releaseUnbilled',
        args[0],
        timing.sellerUnbilled(() => releaseUnbilled(...args)),
      );
  seller.releaseBlocks = (...args) =>
    observe(
      'releaseBlocks',
      args[0],
      timing.sellerRelease(() => releaseBlocks(...args)),
    );
  return {
    report,
    register,
    stages: timing.report,
    restore() {
      Object.assign(buyer, {
        open: buyerOpen,
        beginBlocks,
        approveBlock,
        acknowledgeBlock,
      });
      Object.assign(seller, {
        open: sellerOpen,
        reserveBlocks,
        checkpoint,
        acceptBlock,
        releaseBlocks,
      });
      if (releaseDeclined) buyer.releaseDeclined = releaseDeclined;
      if (releaseDeclinedTogether)
        buyer.releaseDeclinedTogether = releaseDeclinedTogether;
      if (stopAtPrefix) buyer.stopAtPrefix = stopAtPrefix;
      if (releaseUnbilled) seller.releaseUnbilled = releaseUnbilled;
    },
  };
}
