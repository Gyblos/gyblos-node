import type { BuyerApiPolicy } from '@gyblos/protocol/buyer-api';
import { controlAddress } from '@gyblos/protocol/control-validation';

import { x402Id } from './x402-id';
import type { X402Record, X402Summary } from './x402-model';
import { DESKTOP_X402 } from './x402/constants';

export interface UnchargedAnswer {
  id: string;
  mint: string;
}
export type KnownCharge = Pick<
  X402Record,
  'id' | 'free' | 'chargeAtomic' | 'sessionApproval' | 'transaction'
> & { policy: Pick<BuyerApiPolicy, 'mint'> };

function parseAnswer(input: unknown): UnchargedAnswer {
  const { id, mint } = (input ?? {}) as Record<string, unknown>;
  if (!x402Id(id)) throw new Error('Invalid payment');
  return { id, mint: controlAddress(mint) };
}
export function parseUncharged(input: unknown): Pick<X402Summary, 'uncharged'> {
  if (input === undefined) return {};
  if (!Array.isArray(input) || input.length > DESKTOP_X402.MAX_RECORDS)
    throw new Error('Invalid session');
  return { uncharged: input.map(parseAnswer) };
}
export function unchargedSummary(
  summary: X402Summary,
  id: string,
  policy: Pick<BuyerApiPolicy, 'mint'> | null,
): X402Summary {
  if (!policy) return summary;
  const others = (summary.uncharged ?? []).filter((item) => item.id !== id);
  return {
    ...summary,
    uncharged: [...others, { id, mint: policy.mint }].slice(
      -DESKTOP_X402.MAX_RECORDS,
    ),
  };
}
export function knownCharges({
  records,
  uncharged = [],
}: Pick<X402Summary, 'records' | 'uncharged'>): KnownCharge[] {
  return [
    ...records,
    ...uncharged.map(({ id, mint }) => ({
      id,
      free: false,
      chargeAtomic: '0',
      transaction: null,
      policy: { mint },
    })),
  ];
}
