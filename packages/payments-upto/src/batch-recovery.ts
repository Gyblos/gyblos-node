// Buyer-controlled recovery of the existing batch journal; never executes inference or trusts a seller reply.
import type { createSolanaRpc } from '@solana/kit';
import { TOKEN_PROGRAM_ADDRESS } from '@x402/svm';
import {
  UPTO_CHANNEL_ACCOUNT,
  UPTO_ERROR_CODES,
  UPTO_WITHDRAW,
  uptoError,
  type UptoWithdrawResult,
} from 'x402-upto-metered';

import { batchGenerationScanPath } from '@gyblos/config/home-payments';
import { paymentSplits } from '@gyblos/protocol/payment-binding';
import {
  SESSION_CODES,
  SESSION_STATES,
  sessionFail,
  type PaymentSessionTerms,
  type SessionCode,
  type SessionSettlement,
} from '@gyblos/protocol/payment-session';
import type { DiagnosticSink } from '@gyblos/runtime/diagnostics';

import {
  channelAccountExists,
  disproveArchivedAbsence,
} from './batch-archived-absence';
import { archivedAbsenceDiagnostics } from './batch-archived-diagnostics';
import { batchOpeningAbsent } from './batch-opening-proof';
import {
  batchRecoveryCheckpoint,
  retireCompletedControlIntent,
} from './batch-recovery-checkpoint';
import { resumeBatchControl } from './batch-recovery-resend';
import {
  acceptRecoverySettlement,
  landedRecovery,
  scannedSettlement,
} from './batch-recovery-settled';
import { openBuyer } from './batch-session-buyer';
import { readBatchRecord } from './batch-session-state';
import { openBatchStore, type BatchStore } from './batch-session-store';
import type { BatchBuyerOptions, BatchPaths } from './batch-session-types';
import { createBuyerRecoveryRpc } from './buyer-observation-transport';
import { resolveAbsentBatchOpening } from './channel-reconcile-evidence-absence';
import { batchSessionObserver } from './channel-reconcile-evidence-observer';
import { holdsFunds } from './channel-reconcile-evidence-reuse';
import {
  BATCH_BUYER_CHECKPOINTS,
  WITHDRAW_PHASES,
  WITHDRAW_STEPS,
  type UptoBuyerWithdrawStep,
  type WithdrawPhase,
} from './constants';
import {
  BatchRecoveryUncheckedError,
  recoveryBoundary,
  recoveryFail,
  recoveryFailure,
} from './errors';
import { createUptoWithdrawal, type UptoWithdrawRpc } from './withdrawal';

export interface BatchRecoveryOptions {
  paths: BatchPaths;
  generationChannelId?: string;
  payer: BatchBuyerOptions['payer'];
  rpcUrl: string;
  rpc?: ReturnType<typeof createSolanaRpc>;
  now?: () => number;
  signal?: AbortSignal;
  diagnostics?: DiagnosticSink;
  sleep?: (ms: number) => Promise<void>;
  policy?: Pick<PaymentSessionTerms, 'network' | 'mint'>;
  waitForFinal?: boolean;
  byOwner?: true;
}
export interface BatchRecoveryResult extends Omit<UptoWithdrawResult, 'step'> {
  // One channel spans many requests, so it has no single inference digest.
  requestDigest?: never;
  notCreated?: true;
  step: UptoBuyerWithdrawStep;
  channelId: string;
  settlement: SessionSettlement | null;
  failure: SessionCode | null;
  failurePhase: WithdrawPhase | null;
}

export async function recoverBatchBuyer(
  provided: BatchRecoveryOptions,
): Promise<BatchRecoveryResult | undefined> {
  const generationChannelId = provided.generationChannelId;
  const input = {
    ...provided,
    paths:
      generationChannelId === undefined
        ? provided.paths
        : {
            ...provided.paths,
            scan: batchGenerationScanPath(provided.paths, generationChannelId),
          },
  };
  const record = await recoveryBoundary(WITHDRAW_PHASES.POOL, () => {
    input.signal?.throwIfAborted();
    return readBatchRecord(input.paths, generationChannelId);
  });
  if (!record) return undefined;
  if (input.payer.address !== record.terms.buyer)
    return recoveryFail(WITHDRAW_PHASES.POOL, SESSION_CODES.BINDING);
  if (
    input.policy &&
    (input.policy.network !== record.terms.network ||
      input.policy.mint !== record.terms.mint)
  )
    return recoveryFail(WITHDRAW_PHASES.POOL, SESSION_CODES.BINDING);
  const common = {
    paths: input.paths,
    terms: record.terms,
    now: input.now ?? Date.now,
  };
  const store = await recoveryBoundary(WITHDRAW_PHASES.POOL, () =>
    openBatchStore(common, record, true, generationChannelId),
  );
  try {
    const opened = await resolveRecoveryOpening(input, record, common, store);
    if (opened) return opened;
    const observer = await recoveryBoundary(WITHDRAW_PHASES.OBSERVATION, () =>
      batchSessionObserver({
        ...input,
        terms: record.terms,
        generationChannelId,
      }),
    );
    const channelId = store.read().channelId;
    const status = await recoveryBoundary(WITHDRAW_PHASES.OBSERVATION, () =>
      observer.bound(channelId, input.signal),
    );
    if (!holdsFunds(status)) {
      const known = await recoveryBoundary(WITHDRAW_PHASES.OBSERVATION, () =>
        scannedSettlement(input, store, observer),
      );
      if (known) return await acceptRecoverySettlement(store, known);
    }
    if (status === undefined)
      return recoveryFail(
        WITHDRAW_PHASES.OBSERVATION,
        SESSION_CODES.UNVERIFIED,
      );
    await recoveryBoundary(WITHDRAW_PHASES.OBSERVATION, () =>
      retireCompletedControlIntent(
        store,
        status,
        input.rpc ?? createBuyerRecoveryRpc(input.rpcUrl),
        input.payer,
        input.signal,
      ),
    );
    return await withdrawUnsettled(input, store, observer, status);
  } finally {
    await recoveryBoundary(WITHDRAW_PHASES.POOL, () => store.dispose());
  }
}

function notCreatedRecovery(store: BatchStore): BatchRecoveryResult {
  return {
    channelId: store.read().channelId,
    step: WITHDRAW_STEPS.NOTHING,
    transaction: null,
    confirmed: true,
    retryAfterSeconds: null,
    settlement: null,
    failure: null,
    failurePhase: null,
    notCreated: true,
  };
}

async function archivedAccountExists(
  input: BatchRecoveryOptions,
  channelId: string,
  network: string,
) {
  try {
    return await channelAccountExists(
      input.rpc ?? createBuyerRecoveryRpc(input.rpcUrl),
      channelId,
      network,
      input.signal,
    );
  } catch (error) {
    if (input.signal?.aborted) throw error;
    archivedAbsenceDiagnostics(input.diagnostics)(error);
    throw new BatchRecoveryUncheckedError(error);
  }
}

async function resolveRecoveryOpening(
  input: BatchRecoveryOptions,
  record: NonNullable<Awaited<ReturnType<typeof readBatchRecord>>>,
  common: {
    paths: BatchPaths;
    terms: PaymentSessionTerms;
    now: () => number;
  },
  store: BatchStore,
): Promise<BatchRecoveryResult | undefined> {
  if (input.generationChannelId !== undefined && batchOpeningAbsent(record)) {
    const exists = await recoveryBoundary(WITHDRAW_PHASES.OPENING, () =>
      archivedAccountExists(input, record.channelId, record.terms.network),
    );
    if (!exists) return notCreatedRecovery(store);
    await recoveryBoundary(WITHDRAW_PHASES.OPENING, () =>
      disproveArchivedAbsence(
        store,
        {
          ...input,
          terms: record.terms,
          generationChannelId: input.generationChannelId,
        },
        input.signal,
      ),
    );
    return undefined;
  }
  if (
    await recoveryBoundary(WITHDRAW_PHASES.OPENING, () =>
      resolveAbsentBatchOpening(
        store,
        input.rpc ?? createBuyerRecoveryRpc(input.rpcUrl),
        input.signal,
      ),
    )
  )
    return notCreatedRecovery(store);
  if (record.opening) return undefined;
  if (!record.hints)
    return {
      channelId: record.channelId,
      step: WITHDRAW_STEPS.REFUSED,
      transaction: null,
      confirmed: false,
      retryAfterSeconds: null,
      settlement: null,
      failure: SESSION_CODES.UNVERIFIED,
      failurePhase: WITHDRAW_PHASES.POOL,
    };
  await recoveryBoundary(WITHDRAW_PHASES.OPENING, () =>
    openBuyer(
      { ...common, payer: input.payer, hints: async () => record.hints! },
      store,
      () => input.signal?.throwIfAborted(),
      true,
    ),
  );
  return undefined;
}

async function withdrawUnsettled(
  input: BatchRecoveryOptions,
  store: BatchStore,
  observer: ReturnType<typeof batchSessionObserver>,
  status: number,
): Promise<BatchRecoveryResult> {
  const withdraw = () => withdrawBatch(input, store, observer, status);
  if (status === UPTO_CHANNEL_ACCOUNT.statuses.DISTRIBUTED) return withdraw();
  const landed = () => landedRecovery(input, store, observer);
  const before = await landed();
  if (before) return before;
  try {
    const result = await withdraw();
    if (result.settlement) return result;
    return (await landed().catch(() => undefined)) ?? result;
  } catch (error) {
    const after = await landed().catch(() => undefined);
    if (after) return after;
    throw error;
  }
}

async function withdrawBatch(
  input: BatchRecoveryOptions,
  store: BatchStore,
  observer: ReturnType<typeof batchSessionObserver>,
  status: number,
): Promise<BatchRecoveryResult> {
  const channelId = store.read().channelId;
  const checkpoint = await recoveryBoundary(WITHDRAW_PHASES.POOL, () =>
    batchRecoveryCheckpoint(store, input.payer, input.signal),
  );
  const terms = await recoveryBoundary(
    WITHDRAW_PHASES.POOL,
    () => store.read().terms,
  );
  const rpc = input.rpc ?? createBuyerRecoveryRpc(input.rpcUrl);
  const transport = withdrawalRpc(rpc, checkpoint.lifetime);
  const withdrawal = await recoveryBoundary(WITHDRAW_PHASES.WITHDRAWAL, () =>
    createUptoWithdrawal(
      transport,
      {
        payer: input.payer,
        network: terms.network,
        tokenProgram: TOKEN_PROGRAM_ADDRESS,
        ...(input.sleep ? { sleep: input.sleep } : {}),
      },
      input.signal,
    ),
  );
  await recoveryBoundary(WITHDRAW_PHASES.POOL, () => {
    input.signal?.throwIfAborted();
    return store.update((state) => {
      state.state = SESSION_STATES.CLOSING;
      delete state.pending[BATCH_BUYER_CHECKPOINTS.CLOSE_SETTLED];
      if (input.byOwner && input.generationChannelId === undefined)
        state.pending[BATCH_BUYER_CHECKPOINTS.CLOSED_BY_OWNER] = channelId;
    });
  });
  const outcome = await recoveryBoundary(WITHDRAW_PHASES.WITHDRAWAL, () =>
    withdrawal
      .withdraw(
        {
          channelId,
          mint: terms.mint,
          rentPayer: terms.feePayer,
          maxAtomic: terms.depositAtomic,
          splits: paymentSplits(terms),
        },
        checkpoint.recovery,
      )
      .catch((error: unknown) => {
        if (uptoError(error).code === UPTO_ERROR_CODES.JOURNAL_UNAVAILABLE)
          recoveryFailure(WITHDRAW_PHASES.POOL, error);
        throw error;
      }),
  );
  await recoveryBoundary(WITHDRAW_PHASES.OBSERVATION, () =>
    resumeBatchControl(transport, checkpoint.pending, outcome, input.signal),
  );
  const settled = await recoveryBoundary(WITHDRAW_PHASES.OBSERVATION, () => {
    input.signal?.throwIfAborted();
    if (
      outcome.step === WITHDRAW_STEPS.CLOSE_REQUESTED ||
      outcome.step === WITHDRAW_STEPS.WAITING
    )
      return undefined;
    return observer.settlement(channelId, input.signal);
  });
  if (settled) return await acceptRecoverySettlement(store, settled);
  return unfinishedWithdrawal(outcome, channelId, status);
}

function unfinishedWithdrawal(
  outcome: UptoWithdrawResult,
  channelId: string,
  status: number,
): BatchRecoveryResult {
  const undecoded =
    outcome.step === WITHDRAW_STEPS.NOTHING &&
    status === UPTO_CHANNEL_ACCOUNT.statuses.DISTRIBUTED;
  const unverified = outcome.step === WITHDRAW_STEPS.DISTRIBUTED || undecoded;
  return {
    ...outcome,
    channelId,
    settlement: null,
    confirmed: unverified ? false : outcome.confirmed,
    retryAfterSeconds:
      outcome.step === WITHDRAW_STEPS.DISTRIBUTED || undecoded
        ? UPTO_WITHDRAW.recheckSeconds
        : outcome.retryAfterSeconds,
    failure: unverified ? SESSION_CODES.UNVERIFIED : null,
    failurePhase: unverified ? WITHDRAW_PHASES.OBSERVATION : null,
  };
}

function withdrawalRpc(
  rpc: ReturnType<typeof createSolanaRpc>,
  lifetime: Awaited<ReturnType<typeof batchRecoveryCheckpoint>>['lifetime'],
): UptoWithdrawRpc {
  return {
    getGenesisHash: rpc.getGenesisHash.bind(rpc),
    getAccountInfo: rpc.getAccountInfo.bind(rpc),
    getSlot: rpc.getSlot.bind(rpc),
    getBlockTime: rpc.getBlockTime.bind(rpc),
    getEpochInfo: rpc.getEpochInfo.bind(rpc),
    sendTransaction: rpc.sendTransaction.bind(rpc),
    getSignatureStatuses: rpc.getSignatureStatuses.bind(rpc),
    getLatestBlockhash: lifetime
      ? () => ({ send: async () => ({ value: lifetime }) })
      : rpc.getLatestBlockhash.bind(rpc),
  };
}
