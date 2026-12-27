import { address, type Rpc, type SolanaRpcApi } from '@solana/kit';
import { CHANNEL_ACCOUNT_SIZE } from '@x402/svm';

import { TIMEOUTS } from '@gyblos/config';
import { PAYMENT_TRANSACTION_LIMITS } from '@gyblos/config/payment-fees';
import { SESSION_CODES, sessionFail } from '@gyblos/protocol/payment-session';

import { BATCH_OPENING_FUNDS } from './constants';

interface OpeningFundsReader {
  balance(owner: string, signal: AbortSignal): Promise<bigint>;
  rentExemption(bytes: number, signal: AbortSignal): Promise<bigint>;
}

type OpeningFundsRpc = Pick<
  Rpc<SolanaRpcApi>,
  'getBalance' | 'getMinimumBalanceForRentExemption'
>;

const atomicAnswer = (value: unknown): bigint =>
  typeof value === 'bigint' && value >= 0n
    ? value
    : sessionFail(SESSION_CODES.UNAVAILABLE);

export function rpcOpeningFunds(rpc: OpeningFundsRpc): OpeningFundsReader {
  return {
    balance: async (owner, signal) =>
      atomicAnswer(
        (await rpc.getBalance(address(owner)).send({ abortSignal: signal }))
          .value,
      ),
    rentExemption: async (bytes, signal) =>
      atomicAnswer(
        await rpc
          .getMinimumBalanceForRentExemption(BigInt(bytes))
          .send({ abortSignal: signal }),
      ),
  };
}

function feeBudget() {
  const signatures =
    BigInt(PAYMENT_TRANSACTION_LIMITS.maxRequiredSignatures) *
    BATCH_OPENING_FUNDS.lamportsPerSignature;
  const priority =
    (BigInt(PAYMENT_TRANSACTION_LIMITS.maxComputeUnits) *
      BigInt(PAYMENT_TRANSACTION_LIMITS.maxPriorityFeeMicroLamports) +
      BATCH_OPENING_FUNDS.microLamportsPerLamport -
      1n) /
    BATCH_OPENING_FUNDS.microLamportsPerLamport;
  return signatures + priority;
}

export async function openingFundsRequirement(
  reader: OpeningFundsReader,
  signal: AbortSignal = AbortSignal.timeout(TIMEOUTS.rpc),
  openings = 1,
): Promise<bigint> {
  const [channel, token, reserve] = await Promise.all([
    reader.rentExemption(Number(CHANNEL_ACCOUNT_SIZE), signal),
    reader.rentExemption(BATCH_OPENING_FUNDS.tokenAccountBytes, signal),
    reader.rentExemption(BATCH_OPENING_FUNDS.feePayerBytes, signal),
  ]);
  return BigInt(openings) * (channel + token + feeBudget()) + reserve;
}

async function requireOpeningFunds(
  reader: OpeningFundsReader,
  feePayer: string,
  openings: number,
  signal: AbortSignal = AbortSignal.timeout(TIMEOUTS.rpc),
): Promise<void> {
  const [required, balance] = await Promise.all([
    openingFundsRequirement(reader, signal, openings),
    reader.balance(feePayer, signal),
  ]).catch(() => sessionFail(SESSION_CODES.UNAVAILABLE));
  if (balance < required) sessionFail(SESSION_CODES.FEE_PAYER_RENT);
}

export interface OpeningsInProgress {
  count: number;
}

export function selfFundedOpeningFunds(query: {
  rpc: OpeningFundsRpc;
  feePayer: string;
  inProgress: OpeningsInProgress;
}): (ended: Promise<unknown>) => Promise<void> {
  const { inProgress } = query;
  const end = () => {
    inProgress.count--;
  };
  return (ended) => {
    inProgress.count++;
    void ended.then(end, end);
    return requireOpeningFunds(
      rpcOpeningFunds(query.rpc),
      query.feePayer,
      inProgress.count,
    );
  };
}
