import type { HomeEnvironment } from '@gyblos/config';
import { CHANNEL_WHEN_EXHAUSTED } from '@gyblos/node/buyer-init-constants';
import { buyerAtomic } from '@gyblos/protocol/buyer-api';

import {
  setBuyerWhenExhausted,
  type BuyerWhenExhaustedSetting,
} from './auto-settings';
import { readBuyerConfigDocument } from './buyer-config-file';
import { parseBuyerSelectionConfig } from './selection-config';

function setting(value: unknown): BuyerWhenExhaustedSetting | undefined {
  if (!value || typeof value !== 'object' || !('mode' in value))
    return undefined;
  const mode = value.mode;
  const keys = Object.keys(value);
  if (keys.some((key) => key !== 'mode' && key !== 'budgetAtomic'))
    return undefined;
  const hasBudget = 'budgetAtomic' in value;
  const budget =
    hasBudget && buyerAtomic(value.budgetAtomic)
      ? value.budgetAtomic
      : undefined;
  if (hasBudget && !budget) return undefined;
  if (mode === CHANNEL_WHEN_EXHAUSTED.CONTINUE && budget)
    return { mode, budgetAtomic: budget };
  if (
    (mode === CHANNEL_WHEN_EXHAUSTED.ASK ||
      mode === CHANNEL_WHEN_EXHAUSTED.STOP) &&
    !hasBudget
  )
    return { mode };
  return undefined;
}
export async function writeWhenExhaustedJson(
  environment: HomeEnvironment,
  source: string | undefined,
) {
  try {
    const parsed = setting(JSON.parse(source ?? ''));
    if (!parsed) return false;
    await setBuyerWhenExhausted(environment, parsed);
    return true;
  } catch {
    return false;
  }
}
export async function writeLegacyRenewalJson(
  environment: HomeEnvironment,
  source: string | undefined,
) {
  try {
    const value: unknown = JSON.parse(source ?? '');
    if (value !== null && !buyerAtomic(value)) return false;
    await setBuyerWhenExhausted(
      environment,
      value === null
        ? { mode: CHANNEL_WHEN_EXHAUSTED.ASK }
        : { mode: CHANNEL_WHEN_EXHAUSTED.CONTINUE, budgetAtomic: value },
    );
    return true;
  } catch {
    return false;
  }
}
export async function channelSettingsJson(environment: HomeEnvironment) {
  try {
    const document = await readBuyerConfigDocument(environment);
    const session =
      document && parseBuyerSelectionConfig(document.value).session;
    if (!session) return undefined;
    return JSON.stringify({
      whenExhausted: session.whenExhausted ?? null,
      continueBudgetAtomic: session.renewalBudgetAtomic ?? null,
      channelId: session.fundedChannelId ?? null,
    });
  } catch {
    return undefined;
  }
}
