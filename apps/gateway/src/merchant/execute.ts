import { DIAGNOSTICS, ERRORS, LIMITS, STATUS } from '../constants';
import { fault } from '../native-log';
import { makeBatch, type BatchLine } from './batch';
import { MERCHANT_BATCH } from './batch-constants';
import type { Delivery } from './delivery';
import { measure, type Measurement } from './measure';
import { refusal, type Purchase } from './purchase';
import { receipt } from './receipt';
import {
  establish,
  pending,
  recoverUntouched,
  reserve,
  settle,
  type Operator,
} from './settle';
import { MERCHANT_PATHS as PATH } from './transport';

export interface Job {
  purchase: Purchase;
  line: BatchLine;
  delivery: Delivery;
  signal: AbortSignal;
}
type Result = { job: Job; measured: Measurement };

async function execute(
  service: Operator,
  batchId: string,
  job: Job,
): Promise<Result> {
  const { purchase, delivery } = job;
  const response = await service.client(
    PATH.EXECUTE,
    { batchId, purchase },
    AbortSignal.timeout(LIMITS.cliTimeout),
  );
  const measured = await measure(
    response,
    purchase,
    service.offer,
    delivery,
    true,
  );
  return { job, measured };
}
async function runGroup(service: Operator, jobs: Job[], batchId: string) {
  const { journal } = service;
  const operations = await Promise.allSettled(
    jobs.map((job) => execute(service, batchId, job)),
  );
  const results = operations.flatMap((item) =>
    item.status === 'fulfilled' ? [item.value] : [],
  );
  if (results.length)
    journal.recordMany(
      batchId,
      results.map((row) => row.measured.result),
    );
  const current = journal.get(batchId);
  if (results.length !== jobs.length || !current) throw Error(ERRORS.REVIEW);
  await settle(service, current);
  const approved = journal.get(batchId);
  if (!approved) throw Error(ERRORS.REVIEW);
  for (const { job, measured } of results) {
    const { requestId } = job.purchase;
    try {
      if (measured.terminal)
        job.delivery.answer(
          receipt(service, approved, requestId, measured.terminal),
        );
      else job.delivery.fail(refusal(STATUS.UNPROCESSABLE, true, requestId));
    } catch {
      fault(DIAGNOSTICS.phase.REQUEST);
      job.delivery.fail(refusal(STATUS.PROVIDER));
    }
  }
}
function ready(job: Job) {
  if (!job.signal.aborted) return true;
  job.delivery.fail(refusal(STATUS.TIMEOUT, true));
  return false;
}
export function executor(service: Operator) {
  let opened = false;
  return async (group: Job[]) => {
    let sent = false;
    try {
      if (pending(service)) await recoverUntouched(service);
      if (pending(service)) throw Error(ERRORS.REVIEW);
      const candidates = group.filter(ready);
      if (!candidates.length) return;
      if (service.runtime.remainingMs() <= MERCHANT_BATCH.reservationMs)
        throw Error(ERRORS.REVIEW);
      if (!opened) {
        await establish(service);
        opened = true;
      }
      const jobs = candidates.filter(ready);
      if (!jobs.length) return;
      const snapshot = service.runtime.buyer.snapshot();
      const manifest = makeBatch(
        snapshot,
        jobs.map((job) => job.line),
      );
      const batchId = await reserve(service, manifest);
      if (
        jobs.some((job) => job.signal.aborted) ||
        service.runtime.remainingMs() <= MERCHANT_BATCH.executionMs
      ) {
        await recoverUntouched(service);
        for (const job of jobs)
          job.delivery.fail(
            refusal(STATUS.TIMEOUT, true, job.purchase.requestId),
          );
        return;
      }
      if (!service.journal.startAll(batchId)) throw Error(ERRORS.REVIEW);
      sent = true;
      await runGroup(service, jobs, batchId);
    } catch {
      fault(DIAGNOSTICS.phase.REQUEST);
      for (const { delivery } of group)
        delivery.fail(refusal(STATUS.PROVIDER, !sent));
    }
  };
}
