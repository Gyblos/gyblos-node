import { BATCH_SESSION_DEFAULTS } from '@gyblos/config/batch-session';
import {
  CHANNEL_WHEN_EXHAUSTED,
  type ChannelWhenExhausted,
} from '@gyblos/node/buyer-init-constants';
import { isSellerLabel } from '@gyblos/node/catalog-model';
import { buyerAtomic } from '@gyblos/protocol/buyer-api';

export interface ChannelSettings {
  whenExhausted: ChannelWhenExhausted;
  continueBudgetAtomic: string | null;
  savedContinueBudgetAtomic?: string;
  maxChannels: number;
}
export function channelCount(value: unknown) {
  return typeof value === 'number' &&
    Number.isInteger(value) &&
    value >= 1 &&
    value <= BATCH_SESSION_DEFAULTS.maxSessions
    ? value
    : null;
}
export function channelCountText(value: string) {
  return /^[1-9][0-9]?$/.test(value) ? channelCount(Number(value)) : null;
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
  const maxChannels = channelCount(row.maxChannels);
  if (!whenExhausted || maxChannels === null) return undefined;
  if (whenExhausted === CHANNEL_WHEN_EXHAUSTED.CONTINUE)
    return buyerAtomic(budget) && budget !== '0'
      ? { whenExhausted, continueBudgetAtomic: budget, maxChannels }
      : undefined;
  const saved = row.savedContinueBudgetAtomic;
  if (budget !== null) return undefined;
  if (saved === undefined)
    return { whenExhausted, continueBudgetAtomic: null, maxChannels };
  return buyerAtomic(saved) && saved !== '0'
    ? {
        whenExhausted,
        continueBudgetAtomic: null,
        savedContinueBudgetAtomic: saved,
        maxChannels,
      }
    : undefined;
}
export type ChannelSetting = WhenExhaustedSetting | { maxChannels: number };
export function parseWhenExhaustedSetting(value: unknown): ChannelSetting {
  if (!value || typeof value !== 'object' || Array.isArray(value))
    throw new Error('Invalid channel setting');
  const row: Record<string, unknown> = Object.fromEntries(
    Object.entries(value),
  );
  const keys = Object.keys(row);
  const maxChannels = channelCount(row.maxChannels);
  if (keys.length === 1 && maxChannels !== null) return { maxChannels };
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
