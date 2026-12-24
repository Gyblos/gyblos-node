import {
  getSolanaErrorFromInstructionError,
  getSolanaErrorFromTransactionError,
  isSolanaError,
  SOLANA_ERROR__INSTRUCTION_ERROR__UNKNOWN,
  SOLANA_ERROR__TRANSACTION_ERROR__UNKNOWN,
} from '@solana/kit';

const MAX_CUSTOM_ERROR = 0xffffffff;

function unsigned(value: unknown, max = 255): value is number | bigint {
  return (
    (typeof value === 'bigint' ||
      (typeof value === 'number' && Number.isInteger(value))) &&
    value >= 0 &&
    value <= max
  );
}

function variant(value: unknown): value is Record<string, unknown> {
  return (
    !!value &&
    typeof value === 'object' &&
    !Array.isArray(value) &&
    Object.keys(value).length === 1
  );
}

function instruction(value: unknown) {
  if (!Array.isArray(value) || value.length !== 2) return;
  const [index, detail]: unknown[] = value;
  if (!unsigned(index)) return;
  if (
    variant(detail) &&
    Object.hasOwn(detail, 'Custom') &&
    unsigned(detail.Custom, MAX_CUSTOM_ERROR)
  )
    return `InstructionError:${index}:Custom:${detail.Custom}`;
  if (typeof detail !== 'string' || detail === 'Custom') return;
  if (
    !isSolanaError(
      getSolanaErrorFromInstructionError(index, detail),
      SOLANA_ERROR__INSTRUCTION_ERROR__UNKNOWN,
    )
  )
    return `InstructionError:${index}:${detail}`;
}

function failure(value: unknown): string | undefined {
  if (typeof value === 'string') {
    if (
      value === 'DuplicateInstruction' ||
      value === 'InsufficientFundsForRent' ||
      value === 'ProgramExecutionTemporarilyRestricted'
    )
      return;
    if (
      !isSolanaError(
        getSolanaErrorFromTransactionError(value),
        SOLANA_ERROR__TRANSACTION_ERROR__UNKNOWN,
      )
    )
      return value;
    return;
  }
  if (!variant(value)) return;
  const key = Object.keys(value)[0]!;
  const detail = value[key];
  if (key === 'InstructionError') return instruction(detail);
  if (key === 'DuplicateInstruction' && unsigned(detail))
    return `${key}:${detail}`;
  if (
    (key === 'InsufficientFundsForRent' ||
      key === 'ProgramExecutionTemporarilyRestricted') &&
    variant(detail) &&
    Object.hasOwn(detail, 'account_index') &&
    unsigned(detail.account_index)
  )
    return `${key}:${detail.account_index}`;
}

export function hasUptoTransactionStatus(
  value: unknown,
  expected?: { err: unknown },
): value is { err: unknown } {
  if (
    !value ||
    typeof value !== 'object' ||
    Array.isArray(value) ||
    !Object.hasOwn(value, 'err') ||
    !('err' in value)
  )
    return false;
  const status = value.err === null ? null : failure(value.err);
  if (status === undefined) return false;
  if (
    expected &&
    status !== (expected.err === null ? null : failure(expected.err))
  )
    return false;
  if (!('status' in value)) return true;
  const legacy = value.status;
  if (!variant(legacy)) return false;
  return status === null
    ? Object.hasOwn(legacy, 'Ok') && legacy.Ok === null
    : Object.hasOwn(legacy, 'Err') && failure(legacy.Err) === status;
}
