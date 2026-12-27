import { canonicalJson } from '@gyblos/protocol';
import { controlObject } from '@gyblos/protocol/control-validation';
import { SESSION_STATES } from '@gyblos/protocol/payment-session';

import { ERRORS, LIMITS, STATUS } from '../constants';
import { limitedText, parseJson, record } from '../contract';
import {
  acknowledgeBatch,
  approveBatch,
  batchRequest,
  beginBatch,
  type BatchManifest,
} from './batch';
import { MERCHANT_BATCH } from './batch-constants';
import { matchBill, unsentLines, verifiedInvoice } from './batch-manifest';
import {
  journalCharges,
  journalManifest,
  JOURNAL_PHASE as PHASE,
  type JournalEntry,
} from './journal';
import type { Service } from './purchase';
import type { createMerchantBuyer } from './runtime-session';
import {
  MERCHANT_PATHS as PATH,
  type merchantClient,
  type MerchantPath,
} from './transport';

export interface Operator extends Service {
  runtime: Awaited<ReturnType<typeof createMerchantBuyer>>;
  client: ReturnType<typeof merchantClient>;
}
async function send(
  { client }: Operator,
  path: MerchantPath,
  data: unknown,
  signal = AbortSignal.timeout(LIMITS.controlTimeout),
) {
  const reply = await client(path, data, signal);
  const result = parseJson(await limitedText(reply, LIMITS.body));
  if (reply.status !== STATUS.OK) throw Error(ERRORS.REVIEW);
  return result;
}
function matches(actual: unknown, expected: unknown) {
  if (canonicalJson(actual) !== canonicalJson(expected))
    throw Error(ERRORS.REVIEW);
}
export function pending({ runtime, journal }: Operator) {
  const { channelId } = runtime.buyer.snapshot();
  return channelId ? journal.active(channelId) : undefined;
}
export async function establish(service: Operator) {
  const { runtime, offer } = service;
  if (pending(service)) throw Error(ERRORS.REVIEW);
  const preflight = await send(service, PATH.SNAPSHOT, {
    terms: runtime.terms,
    offer,
  });
  const { snapshot } = controlObject(preflight, ['snapshot']);
  const local = runtime.buyer.snapshot();
  if (snapshot !== null) {
    const incomplete =
      local.state === SESSION_STATES.OPEN &&
      local.channelId &&
      local.cumulativeAtomic === '0' &&
      local.reservedAtomic === '0' &&
      record(snapshot) &&
      snapshot.state === SESSION_STATES.OPENING;
    matches(
      snapshot,
      incomplete ? { ...local, state: SESSION_STATES.OPENING } : local,
    );
  }
  if (
    snapshot === null &&
    local.state === SESSION_STATES.OPEN &&
    local.cumulativeAtomic !== '0'
  )
    throw Error(ERRORS.REVIEW);
  return runtime.open(async (payload, signal) => {
    const remote = await send(service, PATH.OPEN, { payload }, signal);
    const opened = runtime.buyer.snapshot();
    matches(remote, opened);
    return opened;
  });
}
export async function reserve(service: Operator, manifest: BatchManifest) {
  const { journal, runtime } = service;
  const { buyer, terms } = runtime;
  const { maxAtomic, requestId: batchId } = batchRequest(manifest);
  if (
    runtime.remainingMs() <= MERCHANT_BATCH.reservationMs ||
    BigInt(maxAtomic) > BigInt(service.offer.maxBatchAtomic) ||
    BigInt(maxAtomic) + BigInt(manifest.baseAtomic) >
      BigInt(terms.depositAtomic)
  )
    throw Error(ERRORS.CREDIT);
  if (!journal.begin(manifest)) throw Error(ERRORS.REVIEW);
  await beginBatch(buyer, manifest);
  journal.reserve(batchId);
  const remote = await send(service, PATH.RESERVE, { manifest });
  matches(remote, { batchId, snapshot: buyer.snapshot() });
  return batchId;
}
export async function settle(service: Operator, entry: JournalEntry) {
  const {
    journal,
    runtime: { buyer },
  } = service;
  const { batchId, phase } = entry;
  const manifest = journalManifest(entry);
  const charges = journalCharges(entry);
  if (phase !== PHASE.READY && phase !== PHASE.APPROVED)
    throw Error(ERRORS.REVIEW);
  if (phase === PHASE.APPROVED && !(await buyer.recoverApproval())) {
    const { snapshot } = controlObject(
      await send(service, PATH.SNAPSHOT, {
        terms: service.runtime.terms,
        offer: service.offer,
      }),
      ['snapshot'],
    );
    const current = buyer.snapshot();
    if (
      current.cumulativeAtomic !== entry.cumulativeAtomic ||
      current.reservedAtomic !== '0'
    )
      throw Error(ERRORS.REVIEW);
    matches(snapshot, current);
    journal.acknowledge(batchId);
    return;
  }
  const untouched =
    entry.started.length === 0 && entry.results.every((row) => row.unsent);
  const invoice =
    phase === PHASE.APPROVED
      ? verifiedInvoice(manifest, charges)
      : await send(
          service,
          PATH.FINISH,
          untouched ? { batchId, untouched: manifest } : { batchId },
        );
  const approval = await approveBatch(buyer, manifest, charges, invoice);
  journal.approve(batchId, approval.bill.cumulativeAtomic);
  const ack = await send(service, PATH.APPROVE, { batchId, approval });
  await acknowledgeBatch(buyer, manifest, approval, ack);
  journal.acknowledge(batchId);
}
export async function recoverClosed(service: Operator, entry: JournalEntry) {
  const approved = entry.phase === PHASE.APPROVED;
  if (
    !approved &&
    (entry.started.length || entry.results.some((row) => !row.unsent))
  )
    return false;
  const { runtime, journal } = service;
  const settled = await runtime.reconcile(
    AbortSignal.timeout(LIMITS.controlTimeout),
  );
  if (!settled) return false;
  const { buyer } = runtime;
  const current = buyer.snapshot();
  const expected = approved ? entry.cumulativeAtomic : entry.baseAtomic;
  if (
    current.state !== SESSION_STATES.CLOSED ||
    current.channelId !== entry.channelId ||
    current.cumulativeAtomic !== expected ||
    settled.channelId !== entry.channelId ||
    settled.chargedAtomic !== expected
  )
    throw Error(ERRORS.REVIEW);
  const local = await buyer.recoverApproval();
  if (!approved) {
    if (local) throw Error(ERRORS.REVIEW);
    journal.declineClosed(entry.batchId, settled);
    return true;
  }
  const { bill } = verifiedInvoice(
    journalManifest(entry),
    journalCharges(entry),
  );
  if (bill.cumulativeAtomic !== expected) throw Error(ERRORS.REVIEW);
  if (local) {
    matchBill(local.bill, bill);
    await buyer.acknowledge(bill.requestId);
  } else if (current.reservedAtomic !== '0') throw Error(ERRORS.REVIEW);
  journal.acknowledge(entry.batchId);
  return true;
}
export async function recoverUntouched(service: Operator) {
  const entry = pending(service);
  if (
    !entry ||
    entry.started.length ||
    entry.results.some((row) => !row.unsent)
  )
    return;
  const { journal, runtime } = service;
  const { batchId } = entry;
  if (entry.phase === PHASE.INTENT || entry.phase === PHASE.RESERVED) {
    const { reservedAtomic, cumulativeAtomic } = runtime.buyer.snapshot();
    if (cumulativeAtomic !== entry.baseAtomic) throw Error(ERRORS.REVIEW);
    if (entry.phase === PHASE.INTENT && reservedAtomic === '0') {
      journal.decline(batchId);
      return;
    }
    if (reservedAtomic !== batchRequest(journalManifest(entry)).maxAtomic)
      throw Error(ERRORS.REVIEW);
    journal.reserve(batchId);
    journal.recordMany(batchId, unsentLines(entry));
  }
  const current = journal.get(batchId);
  if (!current) throw Error(ERRORS.REVIEW);
  await settle(service, current);
}
export async function closeChannel(service: Operator) {
  const { runtime } = service;
  const { channelId } = runtime.buyer.snapshot();
  if (!channelId || pending(service) || (await runtime.buyer.recoverApproval()))
    throw Error(ERRORS.REVIEW);
  const deadline = AbortSignal.timeout(LIMITS.cliTimeout);
  const previous = await runtime.reconcile(deadline);
  if (previous) return previous;
  const remote = await send(service, PATH.CLOSE, { channelId }, deadline);
  const observed = await runtime.reconcile(deadline);
  if (!observed) throw Error(ERRORS.REVIEW);
  matches(remote, observed);
  return observed;
}
