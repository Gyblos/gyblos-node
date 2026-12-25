import { BATCH_SESSION_DEFAULTS } from '@gyblos/config/batch-session';
import {
  controlAtomic,
  controlInteger,
  controlObject,
} from '@gyblos/protocol/control-validation';
import { sessionFail } from '@gyblos/protocol/payment-session';
import { topUpTransaction } from '@gyblos/protocol/session-top-up';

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
  const pending =
    !!value && typeof value === 'object' && Object.hasOwn(value, 'inFlight');
  const row = controlObject(value, [
    'depositedAtomic',
    'sent',
    'sentAt',
    ...(pending ? ['inFlight'] : []),
  ]);
  const depositedAtomic = controlAtomic(row.depositedAtomic);
  const sent = controlInteger(row.sent, 0);
  if (
    sent > BATCH_SESSION_DEFAULTS.maxChannelTopUps ||
    BigInt(depositedAtomic) < BigInt(depositAtomic) ||
    BigInt(depositedAtomic) >
      BigInt(BATCH_SESSION_DEFAULTS.maxChannelDepositAtomic)
  )
    return sessionFail();
  return {
    depositedAtomic,
    sent,
    sentAt: controlInteger(row.sentAt, 0),
    ...(pending && { inFlight: parseInFlight(row.inFlight, depositedAtomic) }),
  };
}

function parseInFlight(value: unknown, depositedAtomic: string) {
  const landed =
    !!value && typeof value === 'object' && Object.hasOwn(value, 'landed');
  const row = controlObject(value, [
    'amountAtomic',
    'transaction',
    'lastValidBlockHeight',
    ...(landed ? ['landed'] : []),
  ]);
  const amountAtomic = controlAtomic(row.amountAtomic);
  if (
    amountAtomic === '0' ||
    (landed && row.landed !== true) ||
    BigInt(depositedAtomic) + BigInt(amountAtomic) >
      BigInt(BATCH_SESSION_DEFAULTS.maxChannelDepositAtomic)
  )
    return sessionFail();
  return {
    amountAtomic,
    transaction: topUpTransaction(row.transaction),
    lastValidBlockHeight: controlAtomic(row.lastValidBlockHeight),
    ...(landed && { landed: true as const }),
  };
}

const inFlightAtomic = ({ topUps }: Pick<BatchRecord, 'topUps'>) =>
  BigInt(topUps?.inFlight?.amountAtomic ?? '0');

export const unlandedAtomic = (record: Pick<BatchRecord, 'topUps'>) =>
  record.topUps?.inFlight?.landed ? 0n : inFlightAtomic(record);

const landedAtomic = ({
  topUps,
  settlement,
}: Pick<BatchRecord, 'topUps' | 'settlement'>) =>
  settlement || !topUps?.inFlight?.landed
    ? undefined
    : topUps.inFlight.amountAtomic;

export function committedDeposit(
  record: Pick<BatchRecord, 'terms' | 'topUps' | 'cumulativeAtomic'>,
) {
  const initial = BigInt(record.terms.depositAtomic);
  const unspent =
    BigInt(confirmedDeposit(record)) +
    inFlightAtomic(record) -
    BigInt(record.cumulativeAtomic);
  return unspent > initial ? unspent : initial;
}

export function rechargedAmounts(record: BatchRecord) {
  if (!record.topUps) return undefined;
  const { settlement, topUps } = record;
  const landed = landedAtomic(record);
  const pendingAtomic = settlement ? undefined : topUps.inFlight?.amountAtomic;
  return {
    recharged: {
      depositAtomic: settlement
        ? String(
            BigInt(settlement.chargedAtomic) +
              BigInt(settlement.refundedAtomic),
          )
        : confirmedDeposit(record),
      committedAtomic: String(committedDeposit(record)),
      ...(pendingAtomic && { pendingAtomic }),
      ...(landed && { landedAtomic: landed }),
      ...(pendingAtomic && !landed && { sendingSince: topUps.sentAt }),
    },
  };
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
