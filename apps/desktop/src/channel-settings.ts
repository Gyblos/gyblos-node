import {
  CHANNEL_WHEN_EXHAUSTED,
  type ChannelWhenExhausted,
} from '@gyblos/node/buyer-init-constants';
import { buyerAtomic } from '@gyblos/protocol/buyer-api';

import { isSellerLabel } from './catalog/model';

export interface ChannelSettings {
  whenExhausted: ChannelWhenExhausted;
  continueBudgetAtomic: string | null;
}
export interface ChannelContinued {
  depositAtomic: string;
  seller: string;
}
export type WhenExhaustedSetting =
  | { mode: typeof CHANNEL_WHEN_EXHAUSTED.CONTINUE; budgetAtomic: string }
  | {
      mode:
        typeof CHANNEL_WHEN_EXHAUSTED.ASK | typeof CHANNEL_WHEN_EXHAUSTED.STOP;
    };

function mode(value: unknown) {
  return Object.values(CHANNEL_WHEN_EXHAUSTED).find((item) => item === value);
}
export function parseChannelSettings(
  value: unknown,
): ChannelSettings | undefined {
  if (!value || typeof value !== 'object' || Array.isArray(value))
    return undefined;
  const row: Record<string, unknown> = Object.fromEntries(
    Object.entries(value),
  );
  const whenExhausted = mode(row.whenExhausted);
  const budget = row.continueBudgetAtomic;
  if (!whenExhausted) return undefined;
  if (whenExhausted === CHANNEL_WHEN_EXHAUSTED.CONTINUE)
    return buyerAtomic(budget) && budget !== '0'
      ? { whenExhausted, continueBudgetAtomic: budget }
      : undefined;
  return budget === null
    ? { whenExhausted, continueBudgetAtomic: null }
    : undefined;
}
export function parseWhenExhaustedSetting(
  value: unknown,
): WhenExhaustedSetting {
  if (!value || typeof value !== 'object' || Array.isArray(value))
    throw new Error('Invalid channel setting');
  const row: Record<string, unknown> = Object.fromEntries(
    Object.entries(value),
  );
  const keys = Object.keys(row);
  const selected = mode(row.mode);
  if (
    selected === CHANNEL_WHEN_EXHAUSTED.CONTINUE &&
    keys.length === 2 &&
    buyerAtomic(row.budgetAtomic) &&
    row.budgetAtomic !== '0'
  )
    return { mode: selected, budgetAtomic: row.budgetAtomic };
  if (
    (selected === CHANNEL_WHEN_EXHAUSTED.ASK ||
      selected === CHANNEL_WHEN_EXHAUSTED.STOP) &&
    keys.length === 1
  )
    return { mode: selected };
  throw new Error('Invalid channel setting');
}
export function parseContinued(value: unknown): ChannelContinued {
  if (!value || typeof value !== 'object' || Array.isArray(value))
    throw new Error('Invalid reply');
  const row: Record<string, unknown> = Object.fromEntries(
    Object.entries(value),
  );
  if (
    Object.keys(row).length !== 2 ||
    !buyerAtomic(row.depositAtomic) ||
    row.depositAtomic === '0' ||
    !isSellerLabel(row.seller)
  )
    throw new Error('Invalid reply');
  return { depositAtomic: row.depositAtomic, seller: row.seller };
}
