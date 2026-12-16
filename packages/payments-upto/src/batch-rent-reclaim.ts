import {
  address,
  type Instruction,
  type KeyPairSigner,
  type Signature,
} from '@solana/kit';
import {
  COMPUTE_BUDGET_PROGRAM_ADDRESS,
  discoverChannelsByRentPayer,
  toFacilitatorSvmSigner,
  type FacilitatorSvmSigner,
} from '@x402/svm';
import { MAX_SAFE_RECLAIMS_PER_TX } from '@x402/svm/batch-settlement/facilitator';
import {
  reclaimInstruction,
  UPTO_CHANNEL_ACCOUNT,
  UPTO_COMMITMENT,
  UPTO_ERROR_CODES,
  UptoError,
  uptoError,
  uptoRead,
  uptoSend,
  type UptoCall,
  type UptoSendRpc,
} from 'x402-upto-metered';

import { reclaimableChannels, reclaimBatches } from '@gyblos/core/rent-reclaim';

import {
  BATCH_RENT_RECLAIM,
  COMPUTE_BUDGET_INSTRUCTIONS as BUDGET,
  SELLER_RENT_PHASES,
  type SellerRentPhase,
} from './constants';
import { limitedFeePayer } from './fee-payer';
import {
  rateLimitedFacilitatorRpc,
  rateLimitedSolanaRpc,
} from './rpc-rate-limit';

export { SELLER_RENT_PHASES };

interface SellerRentReceipt {
  meta: {
    fee: bigint;
    preBalances: readonly bigint[];
    postBalances: readonly bigint[];
  } | null;
}

export interface SellerRentRpc extends UptoSendRpc {
  getSlot(config: { commitment: typeof UPTO_COMMITMENT }): UptoCall<bigint>;
  getTransaction(
    signature: Signature,
    config: {
      encoding: 'json';
      commitment: typeof UPTO_COMMITMENT;
      maxSupportedTransactionVersion: 0;
    },
  ): UptoCall<SellerRentReceipt | null>;
}

export interface SellerRentRecovery {
  lamports: bigint;
  channels: number;
}

export interface SellerRentFailure {
  phase: SellerRentPhase;
  error?: unknown;
}

interface SellerRentSweep {
  reclaimed: number;
  lamports: bigint;
}

interface PendingReclaim {
  transaction: string;
  channelIds: string[];
  lookupFailures: number;
}

interface SellerRentOptions {
  rpc: SellerRentRpc;
  facilitator: Pick<FacilitatorSvmSigner, 'getProgramAccounts'>;
  feePayer: KeyPairSigner;
  network: string;
  record(recovery: SellerRentRecovery): Promise<void>;
  report(failure: SellerRentFailure): void;
  sleep?(ms: number, signal?: AbortSignal): Promise<void>;
  maxTxsPerSweep?: number;
}

export interface SellerRentReclaimer {
  sweep(signal?: AbortSignal): Promise<SellerRentSweep>;
}

function computeUnitLimit(channels: number): Instruction {
  const data = new Uint8Array(BUDGET.limitBytes);
  data[0] = BUDGET.setComputeUnitLimit;
  new DataView(data.buffer).setUint32(
    1,
    BATCH_RENT_RECLAIM.computeUnits.base +
      BATCH_RENT_RECLAIM.computeUnits.perChannel * channels,
    true,
  );
  return { programAddress: address(COMPUTE_BUDGET_PROGRAM_ADDRESS), data };
}

const waitFor = (ms: number, signal?: AbortSignal) =>
  new Promise<void>((resolve, reject) => {
    if (signal?.aborted) return reject(new Error('aborted'));
    const onAbort = () => {
      clearTimeout(timer);
      reject(new Error('aborted'));
    };
    const timer = setTimeout(() => {
      signal?.removeEventListener('abort', onAbort);
      resolve();
    }, ms);
    signal?.addEventListener('abort', onAbort, { once: true });
  });

async function dueChannels(options: SellerRentOptions) {
  const found = await discoverChannelsByRentPayer(
    options.facilitator,
    options.network,
    options.feePayer.address,
  );
  const currentSlot = await uptoRead(
    options.rpc.getSlot({ commitment: UPTO_COMMITMENT }),
  );
  return reclaimableChannels(
    found.map(({ channelId, channel }) => ({
      channelId,
      status: channel.status,
      openSlot: channel.openSlot,
      rentPayer: channel.rentPayer,
    })),
    {
      distributedStatus: UPTO_CHANNEL_ACCOUNT.statuses.DISTRIBUTED,
      rentPayer: options.feePayer.address,
      currentSlot,
      openSlotWindow: BigInt(UPTO_CHANNEL_ACCOUNT.openSlotWindow),
    },
  );
}

async function reclaimedLamports(rpc: SellerRentRpc, transaction: string) {
  const receipt = await uptoRead(
    rpc.getTransaction(transaction as Signature, {
      encoding: 'json',
      commitment: UPTO_COMMITMENT,
      maxSupportedTransactionVersion: 0,
    }),
  );
  if (!receipt?.meta) throw new UptoError(UPTO_ERROR_CODES.UNAVAILABLE);
  return (
    BigInt(receipt.meta.postBalances[0]!) -
    BigInt(receipt.meta.preBalances[0]!) +
    BigInt(receipt.meta.fee)
  );
}

async function settled(rpc: SellerRentRpc, transaction: string) {
  const { value } = await uptoRead(
    rpc.getSignatureStatuses([transaction as Signature], {
      searchTransactionHistory: true,
    }),
  );
  const status = value[0];
  return (
    status !== null &&
    status !== undefined &&
    status.err === null &&
    UPTO_CHANNEL_ACCOUNT.landedStatuses.some(
      (landed) => landed === status.confirmationStatus,
    )
  );
}

function sendQueue(
  due: readonly string[],
  failuresOf: (channelId: string) => number,
): string[][] {
  return [
    ...reclaimBatches(
      due.filter((channelId) => failuresOf(channelId) === 0),
      MAX_SAFE_RECLAIMS_PER_TX,
    ),
    ...due
      .filter((channelId) => failuresOf(channelId) > 0)
      .sort((left, right) => failuresOf(left) - failuresOf(right))
      .map((channelId) => [channelId]),
  ];
}

function untilStopped<T>(work: Promise<T>, signal?: AbortSignal): Promise<T> {
  if (!signal) return work;
  let stop: () => void = () => undefined;
  const stopped = new Promise<never>((_, reject) => {
    stop = () => reject(new Error('stopped'));
    if (signal.aborted) stop();
    else signal.addEventListener('abort', stop, { once: true });
  });
  return Promise.race([work, stopped]).finally(() =>
    signal.removeEventListener('abort', stop),
  );
}

function haltWhenStopped(signal?: AbortSignal) {
  return async () => {
    if (signal?.aborted) throw new Error('stopped');
  };
}

function reclaimInstructions(
  options: SellerRentOptions,
  batch: readonly string[],
): Instruction[] {
  return [
    computeUnitLimit(batch.length),
    ...batch.map((channelId) =>
      reclaimInstruction(channelId, options.feePayer.address),
    ),
  ];
}

function countFailure(failures: Map<string, number>, channelId: string) {
  failures.set(channelId, (failures.get(channelId) ?? 0) + 1);
}

async function countLanded(
  options: SellerRentOptions,
  unsettled: PendingReclaim[],
  failures: Map<string, number>,
  result: SellerRentSweep,
) {
  for (const item of unsettled.splice(0)) {
    let landed: boolean;
    try {
      landed = await settled(options.rpc, item.transaction);
    } catch (error) {
      options.report({ phase: SELLER_RENT_PHASES.RECLAIM, error });
      if (item.lookupFailures + 1 < BATCH_RENT_RECLAIM.maxStatusFailures)
        unsettled.push({ ...item, lookupFailures: item.lookupFailures + 1 });
      continue;
    }
    if (!landed) {
      for (const channelId of item.channelIds)
        countFailure(failures, channelId);
      options.report({ phase: SELLER_RENT_PHASES.RECLAIM });
      continue;
    }
    result.reclaimed += item.channelIds.length;
    result.lamports += await recordReclaimed(
      options,
      item.channelIds.length,
      item.transaction,
    );
  }
}

export function createSellerRentReclaimer(
  options: SellerRentOptions,
): SellerRentReclaimer {
  const payer = limitedFeePayer(options.feePayer);
  const budget = options.maxTxsPerSweep ?? BATCH_RENT_RECLAIM.maxTxsPerSweep;
  const wait = options.sleep ?? waitFor;
  const failures = new Map<string, number>();
  const failuresOf = (channelId: string) => failures.get(channelId) ?? 0;
  const unsettled: PendingReclaim[] = [];
  return {
    async sweep(signal) {
      const result: SellerRentSweep = {
        reclaimed: 0,
        lamports: 0n,
      };
      if (signal?.aborted) return result;
      await countLanded(options, unsettled, failures, result);
      let due: string[];
      try {
        due = await untilStopped(dueChannels(options), signal);
      } catch (error) {
        if (signal?.aborted) return result;
        options.report({ phase: SELLER_RENT_PHASES.SCAN, error });
        return result;
      }
      let queue = sendQueue(due, failuresOf);
      let sent = 0;
      while (queue.length > 0 && sent < budget && !signal?.aborted) {
        const [batch = [], ...rest] = queue;
        queue = rest;
        sent += 1;
        let outcome: { transaction: string; confirmed: boolean };
        try {
          outcome = await uptoSend(
            options.rpc,
            payer,
            reclaimInstructions(options, batch),
            (ms) => wait(ms, signal),
            undefined,
            haltWhenStopped(signal),
          );
        } catch (error) {
          if (signal?.aborted) break;
          if (uptoError(error).code !== UPTO_ERROR_CODES.CHAIN_REJECTED) {
            options.report({ phase: SELLER_RENT_PHASES.RECLAIM, error });
            break;
          }
          if (batch.length > 1) {
            const middle = Math.floor(batch.length / 2);
            queue = [batch.slice(0, middle), batch.slice(middle), ...queue];
            continue;
          }
          const channelId = batch[0]!;
          countFailure(failures, channelId);
          options.report({ phase: SELLER_RENT_PHASES.RECLAIM, error });
          continue;
        }
        if (!outcome.confirmed) {
          unsettled.push({
            transaction: outcome.transaction,
            channelIds: batch,
            lookupFailures: 0,
          });
          continue;
        }
        for (const channelId of batch) failures.delete(channelId);
        result.reclaimed += batch.length;
        result.lamports += await recordReclaimed(
          options,
          batch.length,
          outcome.transaction,
        );
      }
      return result;
    },
  };
}

async function recordReclaimed(
  options: SellerRentOptions,
  channels: number,
  transaction: string,
): Promise<bigint> {
  let lamports = 0n;
  try {
    lamports = await reclaimedLamports(options.rpc, transaction);
  } catch (error) {
    options.report({ phase: SELLER_RENT_PHASES.RECORD, error });
  }
  try {
    await options.record({ lamports, channels });
  } catch (error) {
    options.report({ phase: SELLER_RENT_PHASES.RECORD, error });
  }
  return lamports;
}

export function openSellerRentReclaimer(options: {
  rpcUrl: string;
  feePayer: KeyPairSigner;
  network: string;
  record(recovery: SellerRentRecovery): Promise<void>;
  report(failure: SellerRentFailure): void;
}): SellerRentReclaimer {
  return createSellerRentReclaimer({
    rpc: rateLimitedSolanaRpc(options.rpcUrl),
    facilitator: toFacilitatorSvmSigner(
      limitedFeePayer(options.feePayer),
      rateLimitedFacilitatorRpc(options.rpcUrl),
    ),
    feePayer: options.feePayer,
    network: options.network,
    record: options.record,
    report: options.report,
  });
}
