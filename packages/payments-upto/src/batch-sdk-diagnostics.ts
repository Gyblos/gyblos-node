// Only pinned SDK codes can leave the adapter. Free text can include private RPC or transaction data.
import type { SettleResponse, VerifyResponse } from '@x402/core/types';

import {
  PaymentSessionError,
  SESSION_CODES,
} from '@gyblos/protocol/payment-session';
import { DIAGNOSTIC_FORMAT } from '@gyblos/runtime/constants';

import {
  BATCH_SDK_DIAGNOSTIC_CODES,
  BATCH_SETTLE_CHAIN_ERRORS as KINDS,
  BATCH_SETTLE_MESSAGE_LIMITS as LIMITS,
  type BatchSettleChainError,
} from './constants';

function fromReason(reason: unknown) {
  if (typeof reason === 'string')
    return BATCH_SDK_DIAGNOSTIC_CODES.find(
      (code) => reason === code || reason.startsWith(code + ':'),
    );
}
function batchSdkReason(reason: unknown) {
  const code = fromReason(reason);
  return code ? new Error(code) : undefined;
}

interface BatchSettleDetail {
  chainError: BatchSettleChainError;
  instructionIndex?: number;
  programError?: number;
}
const settleDetails = new WeakMap<Error, BatchSettleDetail>();
const DECIMAL = 10;
const HEX = 16;
const INSTRUCTION_PATTERNS: readonly {
  pattern: RegExp;
  programErrorRadix?: number;
}[] = [
  {
    pattern:
      /InstructionError"?\s*(?::\s*)?\[\s*(\d{1,10})\s*,\s*\{\s*"?Custom"?\s*:\s*(\d{1,20})\s*\}/,
    programErrorRadix: DECIMAL,
  },
  {
    pattern:
      /Instruction (\d{1,10}): custom program error: 0x([0-9a-f]{1,16})\b/i,
    programErrorRadix: HEX,
  },
  { pattern: /InstructionError"?\s*(?::\s*)?\[\s*(\d{1,10})\s*,/ },
];
const KIND_PATTERNS: readonly (readonly [RegExp, BatchSettleChainError])[] = [
  [
    /InsufficientFundsForFee|insufficient funds for fee/i,
    KINDS.INSUFFICIENT_FUNDS_FOR_FEE,
  ],
  [/BlockhashNotFound|blockhash not found/i, KINDS.BLOCKHASH_NOT_FOUND],
  [
    /BlockheightExceeded|block height exceeded|blockhash is no longer valid|blockhash expired/i,
    KINDS.BLOCKHASH_EXPIRED,
  ],
  [/AccountNotFound|account not found/i, KINDS.ACCOUNT_NOT_FOUND],
  [
    /InsufficientFunds|insufficient funds|insufficient lamports/i,
    KINDS.INSUFFICIENT_FUNDS,
  ],
];
function bounded(value: string | undefined, radix: number, max: number) {
  if (value === undefined) return undefined;
  const parsed = parseInt(value, radix);
  return Number.isSafeInteger(parsed) && parsed >= 0 && parsed <= max
    ? parsed
    : undefined;
}
function settleDetail(message: string): BatchSettleDetail {
  const text = message.slice(0, LIMITS.scanCharacters);
  for (const { pattern, programErrorRadix } of INSTRUCTION_PATTERNS) {
    const found = pattern.exec(text);
    if (!found) continue;
    const instructionIndex = bounded(
      found[1],
      DECIMAL,
      DIAGNOSTIC_FORMAT.maxInstructionIndex,
    );
    const programError =
      programErrorRadix === undefined
        ? undefined
        : bounded(
            found[2],
            programErrorRadix,
            DIAGNOSTIC_FORMAT.maxProgramError,
          );
    return {
      chainError: KINDS.INSTRUCTION_ERROR,
      ...(instructionIndex === undefined ? {} : { instructionIndex }),
      ...(programError === undefined ? {} : { programError }),
    };
  }
  return {
    chainError:
      KIND_PATTERNS.find(([pattern]) => pattern.test(text))?.[1] ?? KINDS.OTHER,
  };
}
const MAX_CAUSES = 4;
function causes(error: unknown) {
  const found: Error[] = [];
  for (
    let current = error;
    found.length < MAX_CAUSES && current instanceof Error;
    current = current.cause
  )
    found.push(current);
  return found;
}
export function batchSdkSettleDetail(error: unknown) {
  for (const current of causes(error)) {
    const detail = settleDetails.get(current);
    if (detail) return { ...detail };
  }
}
export function batchSdkDiagnosticCode(error: unknown) {
  for (const current of causes(error)) {
    const code = fromReason(current.message);
    if (code) return code;
  }
}

export function requireVerifiedPayer(verdict: VerifyResponse, payer: string) {
  if (!verdict.isValid || verdict.payer !== payer)
    throw new PaymentSessionError(SESSION_CODES.UNVERIFIED, {
      cause: verdict.isValid
        ? undefined
        : batchSdkReason(verdict.invalidReason),
    });
}
export function requireSettlementResponse(
  response: SettleResponse,
  network: string,
) {
  if (
    !response.success ||
    response.network !== network ||
    !response.transaction
  ) {
    const cause = response.success
      ? undefined
      : batchSdkReason(response.errorReason);
    if (cause && typeof response.errorMessage === 'string')
      settleDetails.set(cause, settleDetail(response.errorMessage));
    throw new PaymentSessionError(SESSION_CODES.UNAVAILABLE, { cause });
  }
}
