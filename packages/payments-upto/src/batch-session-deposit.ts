import { BATCH_SESSION_DEFAULTS } from '@gyblos/config/batch-session';
import { controlAtomic } from '@gyblos/protocol/control-validation';
import { sessionFail } from '@gyblos/protocol/payment-session';

import type { BatchRecord } from './batch-session-types';

export function confirmedDeposit({
  terms,
  depositedAtomic,
}: Pick<BatchRecord, 'terms' | 'depositedAtomic'>) {
  return depositedAtomic ?? terms.depositAtomic;
}

export const depositedKey = (value: unknown) =>
  !!value &&
  typeof value === 'object' &&
  Object.hasOwn(value, 'depositedAtomic')
    ? ['depositedAtomic']
    : [];

export function depositedField(
  row: Record<string, unknown>,
  terms: BatchRecord['terms'],
  cumulativeAtomic: string,
) {
  const field = Object.hasOwn(row, 'depositedAtomic')
    ? { depositedAtomic: controlAtomic(row.depositedAtomic) }
    : {};
  const total = BigInt(confirmedDeposit({ terms, ...field }));
  if (
    BigInt(cumulativeAtomic) > total ||
    (field.depositedAtomic !== undefined &&
      (row.opening === null ||
        total <= BigInt(terms.depositAtomic) ||
        total > BigInt(BATCH_SESSION_DEFAULTS.maxChannelDepositAtomic)))
  )
    return sessionFail();
  return field;
}
