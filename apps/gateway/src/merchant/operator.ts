import { setTimeout as delay } from 'node:timers/promises';

import { COMMANDS, DIAGNOSTICS, STATUS, type Command } from '../constants';
import { record } from '../contract';
import { fault } from '../native-log';
import { provenReleases } from '../proven-release';
import { uuid } from '../wire';
import { MERCHANT_BATCH } from './batch-constants';
import { Delivery } from './delivery';
import { executor, type Job } from './execute';
import { JOURNAL_PHASE as PHASE } from './journal';
import { merchantOffer, merchantPurchase, refusal } from './purchase';
import { readReceipt } from './receipt';
import {
  closeChannel,
  pending,
  recoverClosed,
  recoverUntouched,
  settle,
  type Operator,
} from './settle';

function take(queue: Job[], maximum: string) {
  const jobs: Job[] = [];
  let available = BigInt(maximum);
  for (const next of queue) {
    const amount = BigInt(next.line.maxAtomic);
    if (amount > available) break;
    available -= amount;
    jobs.push(next);
  }
  queue.splice(0, jobs.length);
  return jobs;
}
function admission(service: Operator) {
  const queued: Job[] = [];
  const occupied = new Set<string>();
  const execute = executor(service);
  let running: Promise<void> | undefined;
  let stopped = false;
  async function flush() {
    await delay(MERCHANT_BATCH.windowMs);
    while (queued.length) {
      const group = take(queued, service.offer.maxBatchAtomic);
      await execute(group);
      for (const job of group) occupied.delete(job.line.requestId);
    }
  }
  function schedule() {
    running = flush().finally(() => {
      running = undefined;
      if (queued.length) schedule();
    });
  }
  function admit(body: unknown, signal: AbortSignal) {
    const { purchase, line } = merchantPurchase(service, body);
    if (
      occupied.has(line.requestId) ||
      service.journal.findRequest(line.requestId)
    )
      return refusal(STATUS.CONFLICT);
    if (stopped || signal.aborted || occupied.size >= service.offer.capacity)
      return refusal(STATUS.BUSY, true);
    const delivery = new Delivery(purchase.chat.stream === true, true);
    occupied.add(line.requestId);
    queued.push({ purchase, line, delivery, signal });
    if (!running) schedule();
    return delivery.reply;
  }
  return {
    admit,
    busy: () => !!running,
    async drain() {
      stopped = true;
      while (running) await running;
    },
  };
}
export function createMerchantOperator(options: Operator) {
  const service = { ...options, offer: merchantOffer(options.offer) };
  const queue = admission(service);
  const releases = provenReleases();
  let recovering: Promise<void> | undefined;
  async function resume() {
    try {
      const entry = pending(service);
      if (entry && (await recoverClosed(service, entry))) return;
      if (entry && !entry.started.length) {
        await recoverUntouched(service);
        return;
      }
      if (
        entry &&
        (entry.phase === PHASE.APPROVED || entry.phase === PHASE.READY)
      )
        await settle(service, entry);
    } catch {
      fault(DIAGNOSTICS.phase.REQUEST);
    }
  }
  async function recover() {
    if (queue.busy()) return;
    recovering ??= resume().finally(() => {
      recovering = undefined;
    });
    await recovering;
  }
  async function run(command: Command, body: unknown, signal: AbortSignal) {
    try {
      if (command === COMMANDS.RECEIPT) {
        await recover();
        return readReceipt(service, body, releases.has);
      }
      if (command !== COMMANDS.CHAT) return refusal(STATUS.BAD, true);
      const admit = async () => {
        try {
          return recovering
            ? refusal(STATUS.BUSY, true)
            : await queue.admit(body, signal);
        } catch {
          fault(DIAGNOSTICS.phase.REQUEST);
          return refusal(STATUS.BAD, true);
        }
      };
      const id = record(body) && body.requestId;
      return await (uuid(id) ? releases.watch(id, admit) : admit());
    } catch {
      fault(DIAGNOSTICS.phase.REQUEST);
      return refusal(STATUS.BAD, command === COMMANDS.CHAT);
    }
  }
  async function drain() {
    await queue.drain();
    await recovering;
  }
  return {
    run,
    recover,
    drain,
    async closeChannel() {
      await drain();
      await recover();
      return closeChannel(service);
    },
  };
}
