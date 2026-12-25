import { BATCH_SESSION_DEFAULTS } from '@gyblos/config/batch-session';
import {
  controlAtomic,
  controlInteger,
  controlObject,
} from '@gyblos/protocol/control-validation';
import { sessionFail } from '@gyblos/protocol/payment-session';

import type { BatchRecord } from './batch-session-types';

export function topUpsOf({
  terms,
  topUps,
}: Pick<BatchRecord, 'terms' | 'topUps'>) {
  return topUps ?? { depositedAtomic: terms.depositAtomic, sent: 0, sentAt: 0 };
}

export const confirmedDeposit = (
  record: Pick<BatchRecord, 'terms' | 'topUps'>,
) => topUpsOf(record).depositedAtomic;

export const topUpsKey = (value: unknown) =>
  !!value && typeof value === 'object' && Object.hasOwn(value, 'topUps')
    ? ['topUps']
    : [];

function parseTopUps(
  value: unknown,
  { depositAtomic }: BatchRecord['terms'],
): NonNullable<BatchRecord['topUps']> {
  const row = controlObject(value, ['depositedAtomic', 'sent', 'sentAt']);
  const depositedAtomic = controlAtomic(row.depositedAtomic);
  const sent = controlInteger(row.sent, 0);
  if (
    sent > BATCH_SESSION_DEFAULTS.maxChannelTopUps ||
    BigInt(depositedAtomic) < BigInt(depositAtomic) ||
    BigInt(depositedAtomic) >
      BigInt(BATCH_SESSION_DEFAULTS.maxChannelDepositAtomic)
  )
    return sessionFail();
  return { depositedAtomic, sent, sentAt: controlInteger(row.sentAt, 0) };
}

export function topUpsField(
  row: Record<string, unknown>,
  terms: BatchRecord['terms'],
  cumulativeAtomic: string,
) {
  const field = Object.hasOwn(row, 'topUps')
    ? { topUps: parseTopUps(row.topUps, terms) }
    : {};
  if (
    BigInt(cumulativeAtomic) > BigInt(confirmedDeposit({ terms, ...field })) ||
    (field.topUps && row.opening === null)
  )
    return sessionFail();
  return field;
}
