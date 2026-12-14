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
  SELLER_RENT_PHASES,
  type SellerRentPhase,
} from './constants';
import {
  LIMIT_BYTES,
  limitedFeePayer,
  SET_COMPUTE_UNIT_LIMIT,
} from './fee-payer';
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
  channels: number;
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
  const data = new Uint8Array(LIMIT_BYTES);
  data[0] = SET_COMPUTE_UNIT_LIMIT;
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
    const timer = setTimeout(resolve, ms);
    signal?.addEventListener(
      'abort',
      () => {
        clearTimeout(timer);
        reject(new Error('aborted'));
      },
      { once: true },
    );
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
    rpc.getSignatureStatuses([transaction as Signature]),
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

async function countLanded(
  options: SellerRentOptions,
  unsettled: PendingReclaim[],
  result: SellerRentSweep,
) {
  for (const item of unsettled.splice(0)) {
    let landed: boolean;
    try {
      landed = await settled(options.rpc, item.transaction);
    } catch (error) {
      options.report({ phase: SELLER_RENT_PHASES.RECLAIM, error });
      continue;
    }
    if (!landed) continue;
    result.reclaimed += item.channels;
    result.lamports += await recordReclaimed(
      options,
      item.channels,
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
  const refusals = new Map<string, number>();
  const refusalsOf = (channelId: string) => refusals.get(channelId) ?? 0;
  const unsettled: PendingReclaim[] = [];
  return {
    async sweep(signal) {
      const result: SellerRentSweep = {
        reclaimed: 0,
        lamports: 0n,
      };
      if (signal?.aborted) return result;
      await countLanded(options, unsettled, result);
      let due: string[];
      try {
        due = await dueChannels(options);
      } catch (error) {
        options.report({ phase: SELLER_RENT_PHASES.SCAN, error });
        return result;
      }
      let queue = reclaimBatches(
        [...due].sort((left, right) => refusalsOf(left) - refusalsOf(right)),
        MAX_SAFE_RECLAIMS_PER_TX,
      );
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
            [
              computeUnitLimit(batch.length),
              ...batch.map((channelId) =>
                reclaimInstruction(channelId, options.feePayer.address),
              ),
            ],
            (ms) => wait(ms, signal),
          );
        } catch (error) {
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
          refusals.set(channelId, refusalsOf(channelId) + 1);
          options.report({ phase: SELLER_RENT_PHASES.RECLAIM, error });
          continue;
        }
        if (!outcome.confirmed) {
          unsettled.push({
            transaction: outcome.transaction,
            channels: batch.length,
          });
          continue;
        }
        for (const channelId of batch) refusals.delete(channelId);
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
