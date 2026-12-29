import type { HomeEnvironment } from '@gyblos/config';
import { BATCH_SESSION_DEFAULTS } from '@gyblos/config/batch-session';
import { CHANNEL_WHEN_EXHAUSTED } from '@gyblos/node/buyer-init-constants';
import { BUYER_SIDECAR_EXIT, buyerAtomic } from '@gyblos/protocol/buyer-api';

import {
  OpenChannelDepositError,
  setBuyerChannelTerms,
  setBuyerMaxChannels,
  setBuyerWhenExhausted,
  type BuyerChannelTerms,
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
export async function writeMaxChannelsJson(
  environment: HomeEnvironment,
  source: string | undefined,
) {
  const count = /^[1-9][0-9]?$/.test(source ?? '') ? Number(source) : 0;
  if (count < 1 || count > BATCH_SESSION_DEFAULTS.maxSessions) return false;
  try {
    await setBuyerMaxChannels(environment, count);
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
      savedContinueBudgetAtomic: session.savedRenewalBudgetAtomic,
      maxChannels: session.maxChannels ?? BATCH_SESSION_DEFAULTS.maxChannels,
    });
  } catch {
    return undefined;
  }
}
function channelTerms(value: unknown): BuyerChannelTerms | undefined {
  if (!value || typeof value !== 'object') return undefined;
  if (
    Object.keys(value).some(
      (key) => key !== 'automatic' && key !== 'depositAtomic',
    )
  )
    return undefined;
  if (!('automatic' in value) || typeof value.automatic !== 'boolean')
    return undefined;
  if (!('depositAtomic' in value) || !buyerAtomic(value.depositAtomic))
    return undefined;
  return { automatic: value.automatic, depositAtomic: value.depositAtomic };
}
export async function writeChannelTermsJson(
  environment: HomeEnvironment,
  source: string | undefined,
) {
  try {
    const terms = channelTerms(JSON.parse(source ?? ''));
    if (!terms) return 1;
    await setBuyerChannelTerms(environment, terms);
    return 0;
  } catch (error) {
    return error instanceof OpenChannelDepositError
      ? BUYER_SIDECAR_EXIT.OPEN_CHANNEL_DEPOSIT
      : 1;
  }
}
