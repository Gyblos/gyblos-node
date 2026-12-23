import {
  desktopRequestBinding,
  isOpeningIntent,
  type DesktopRequestBinding,
} from '@gyblos/node/desktop-opening';
import type { SessionApproval } from '@gyblos/node/session-accounting';
import { buyerAtomic, type BuyerApiPolicy } from '@gyblos/protocol/buyer-api';

import { spendingScope } from './spending-scope';
import {
  parseX402Summary,
  spendingPolicy,
  x402Id,
  type UncertainSpending,
  type X402Summary,
} from './x402-model';
import { DESKTOP_X402 } from './x402/constants';

export interface UncertainCharge {
  id: string;
  openingIntent: string;
  sessionId: string;
  policy: BuyerApiPolicy;
  ref: DesktopRequestBinding;
}
export interface ObservedCharge {
  chargeAtomic: string;
  transaction: string | null;
  sessionApproval?: SessionApproval;
}
export type ObserveCharge = (
  ref: DesktopRequestBinding,
  policy: BuyerApiPolicy,
) => Promise<ObservedCharge | undefined>;

function parseCharge(input: unknown): UncertainCharge {
  if (!input || typeof input !== 'object')
    throw new Error('Spending record unavailable');
  const row = input as Record<string, unknown>;
  if (
    !x402Id(row.id) ||
    !x402Id(row.sessionId) ||
    !isOpeningIntent(row.openingIntent)
  )
    throw new Error('Spending record unavailable');
  return {
    id: row.id,
    openingIntent: row.openingIntent,
    sessionId: row.sessionId,
    policy: spendingPolicy(row.policy),
    ref: desktopRequestBinding(row.ref),
  };
}
export function parseUncertainCharges(
  input: unknown,
  { records }: X402Summary,
  pending: string | null,
) {
  if (input === undefined) return [];
  if (!Array.isArray(input) || input.length > DESKTOP_X402.MAX_RECORDS)
    throw new Error('Spending record unavailable');
  const rows: UncertainCharge[] = input.map(parseCharge);
  const ids = [...rows, ...records].map((row) => row.id);
  if (pending !== null) ids.push(pending);
  if (new Set(ids).size !== ids.length)
    throw new Error('Spending record unavailable');
  return rows;
}
export function answerRecordable(
  { records, uncertain = [] }: Pick<X402Summary, 'records' | 'uncertain'>,
  id: string,
) {
  const rows = [...records, ...uncertain];
  return (
    rows.length < DESKTOP_X402.MAX_RECORDS &&
    rows.every((item) => item.id !== id)
  );
}
export function uncertainSpending(rows: readonly UncertainCharge[]): {
  uncertain?: UncertainSpending[];
} {
  return rows.length === 0
    ? {}
    : {
        uncertain: rows.map(({ id, sessionId, policy }) => ({
          id,
          sessionId,
          maxAtomic: policy.maxAtomic,
          scope: spendingScope(policy),
        })),
      };
}
export function chargedSummary(
  summary: X402Summary,
  { id, sessionId, policy }: Omit<UncertainCharge, 'openingIntent' | 'ref'>,
  result: ObservedCharge & { free: boolean },
  selectedModel?: string,
) {
  if (
    !buyerAtomic(result.chargeAtomic) ||
    BigInt(result.chargeAtomic) > BigInt(policy.maxAtomic)
  )
    throw new Error('Payment needs review');
  return parseX402Summary({
    ...summary,
    spentAtomic: String(
      BigInt(summary.spentAtomic) +
        (sessionId === summary.sessionId ? BigInt(result.chargeAtomic) : 0n),
    ),
    records: [
      ...summary.records,
      {
        id,
        sessionId,
        at: Date.now(),
        policy,
        ...(selectedModel && !result.free && { selectedModel }),
        ...result,
      },
    ],
  });
}
