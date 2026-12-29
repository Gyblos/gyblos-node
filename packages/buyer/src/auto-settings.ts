import {
  batchPoolPathsIn,
  ROLE_FILES,
  rolePathIn,
  type HomeEnvironment,
} from '@gyblos/config';
import {
  BATCH_SESSION_DEFAULTS,
  channelDepositInRange,
  NO_SPENDING_CAP_ATOMIC,
} from '@gyblos/config/batch-session';
import { updatePriceCeilingsV2 } from '@gyblos/core/pricing-v2';
import { checkBuyerInit } from '@gyblos/node/buyer-init';
import { CHANNEL_WHEN_EXHAUSTED } from '@gyblos/node/buyer-init-constants';
import { withStoppedBuyer } from '@gyblos/node/buyer-runtime';
import { atomicToUsdc, usdcToAtomic } from '@gyblos/node/node-config-price';
import {
  entryCommitted,
  inspectBatchPool,
} from '@gyblos/payments-upto/batch-session';
import { buyerAtomic } from '@gyblos/protocol/buyer-api';
import { P2P_ROLES } from '@gyblos/protocol/constants';
import type { TokenPricesV2 } from '@gyblos/protocol/control-types';
import { SESSION_STATES } from '@gyblos/protocol/payment-session';
import { acquireProcessLock } from '@gyblos/runtime/private-file';

import {
  readBuyerConfigDocument,
  writeBuyerConfigDocument,
} from './buyer-config-file';
import { BUYER_SETTINGS_MESSAGES } from './constants';
import { parseBuyerSelectionConfig } from './selection-config';

export class AutoSettingsError extends Error {}
export class OpenChannelDepositError extends AutoSettingsError {}

function record(value: unknown): Record<string, unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value))
    throw new AutoSettingsError('Invalid buyer settings.');
  return Object.fromEntries(Object.entries(value));
}

export function withAutoPrices(value: unknown, prices: TokenPricesV2 | null) {
  const config = parseBuyerSelectionConfig(value);
  if (!config.discovery?.open || config.sellers.length || config.pinnedNodeId)
    throw new AutoSettingsError(
      'Auto needs an open-discovery buyer without a pinned or configured seller.',
    );
  if (prices && (!config.session || config.request.maxAtomic === '0'))
    throw new AutoSettingsError(
      'Set a positive maximum per response and a channel policy before enabling paid Auto.',
    );
  const raw = record(value);
  const discovery = record(raw.discovery);
  if (!prices) delete discovery.paidAuto;
  else discovery.paidAuto = true;
  const next = {
    ...raw,
    discovery,
    ...(prices && {
      request: {
        ...record(raw.request),
        priceCeilings: updatePriceCeilingsV2(
          config.request.priceCeilings,
          prices,
        ),
      },
    }),
  };
  parseBuyerSelectionConfig(next);
  return next;
}

export interface BuyerChannelTerms {
  automatic: boolean;
  depositAtomic: string;
}
async function assertOpenChannelDeposit(
  environment: HomeEnvironment,
  depositAtomic: string,
) {
  const rows = await inspectBatchPool(batchPoolPathsIn(environment)).catch(
    () => {
      throw new AutoSettingsError(
        'The payment channels could not be read. Try again.',
      );
    },
  );
  if (
    rows.some(
      ({ stored, terms }) =>
        stored &&
        !stored.notCreated &&
        stored.snapshot.state === SESSION_STATES.OPEN &&
        Date.now() < terms.expiresAt &&
        BigInt(entryCommitted({ stored, terms })) > BigInt(depositAtomic),
    )
  )
    throw new OpenChannelDepositError(
      'Wait for the open channel to close before lowering the deposit below it.',
    );
}
async function withChannelTerms(
  value: unknown,
  terms: BuyerChannelTerms,
  environment: HomeEnvironment,
) {
  const config = parseBuyerSelectionConfig(value);
  if (!config.session)
    throw new AutoSettingsError(
      'Set a channel policy before changing the channel deposit.',
    );
  if (!channelDepositInRange(BigInt(terms.depositAtomic)))
    throw new AutoSettingsError(
      'The channel deposit must be from ' +
        atomicToUsdc(BigInt(BATCH_SESSION_DEFAULTS.minDepositAtomic)) +
        ' to ' +
        atomicToUsdc(BigInt(BATCH_SESSION_DEFAULTS.maxDepositAtomic)) +
        ' USDC.',
    );
  if (
    config.session.renewalBudgetAtomic !== undefined &&
    BigInt(config.session.renewalBudgetAtomic) < BigInt(terms.depositAtomic)
  )
    throw new AutoSettingsError(
      'The continue limit must cover one channel deposit.',
    );
  if (terms.depositAtomic !== config.session.depositAtomic) {
    if (BigInt(config.request.maxAtomic) > BigInt(terms.depositAtomic))
      throw new AutoSettingsError(MAX_SPEND_ABOVE_DEPOSIT);
    await assertOpenChannelDeposit(environment, terms.depositAtomic);
  }
  const raw = record(value);
  const next = {
    ...raw,
    session: {
      ...record(raw.session),
      automaticChannels: terms.automatic,
      depositAtomic: terms.depositAtomic,
    },
  };
  parseBuyerSelectionConfig(next);
  return next;
}

export type BuyerWhenExhaustedSetting =
  | { mode: typeof CHANNEL_WHEN_EXHAUSTED.CONTINUE; budgetAtomic: string }
  | { mode: typeof CHANNEL_WHEN_EXHAUSTED.ASK }
  | { mode: typeof CHANNEL_WHEN_EXHAUSTED.STOP };

async function withWhenExhausted(
  value: unknown,
  setting: BuyerWhenExhaustedSetting,
) {
  const config = parseBuyerSelectionConfig(value);
  if (!config.session)
    throw new AutoSettingsError(
      'Set a channel policy before configuring exhausted-channel behavior.',
    );
  if (
    setting.mode === CHANNEL_WHEN_EXHAUSTED.CONTINUE &&
    (!buyerAtomic(setting.budgetAtomic) ||
      setting.budgetAtomic === '0' ||
      BigInt(setting.budgetAtomic) < BigInt(config.session.depositAtomic))
  )
    throw new AutoSettingsError(
      'The continuation limit must cover at least one channel deposit.',
    );
  const raw = record(value);
  const session = record(raw.session);
  const limit =
    config.session.renewalBudgetAtomic ??
    config.session.savedRenewalBudgetAtomic;
  delete session.renewalBudgetAtomic;
  delete session.savedRenewalBudgetAtomic;
  session.whenExhausted = setting.mode;
  if (setting.mode === CHANNEL_WHEN_EXHAUSTED.CONTINUE)
    session.renewalBudgetAtomic = setting.budgetAtomic;
  else if (limit !== undefined && limit !== NO_SPENDING_CAP_ATOMIC)
    session.savedRenewalBudgetAtomic = limit;
  const next = { ...raw, session };
  parseBuyerSelectionConfig(next);
  return next;
}

function updateStoppedBuyer(
  environment: HomeEnvironment,
  update: (value: unknown) => Promise<unknown>,
) {
  return withStoppedBuyer(environment, async () => {
    const lock = await acquireProcessLock(
      rolePathIn(environment, P2P_ROLES.BUYER, ROLE_FILES.buyerInitLock),
    );
    try {
      const { exists } = await checkBuyerInit(environment);
      if (!exists)
        throw new AutoSettingsError(BUYER_SETTINGS_MESSAGES.INIT_REQUIRED);
      const document = await readBuyerConfigDocument(environment, {
        removeRetired: true,
        validate: update,
      });
      if (!document)
        throw new AutoSettingsError(BUYER_SETTINGS_MESSAGES.MISSING);
      const next = await update(document.value);
      await lock.verify();
      await writeBuyerConfigDocument(document.path, next);
      return document.removed;
    } finally {
      await lock.release();
    }
  });
}

export function setBuyerWhenExhausted(
  environment: HomeEnvironment,
  setting: BuyerWhenExhaustedSetting,
) {
  return updateStoppedBuyer(environment, (raw) =>
    withWhenExhausted(raw, setting),
  );
}

export const MAX_CHANNELS_USAGE = `Usage: gyblos buyer max-channels <1-${BATCH_SESSION_DEFAULTS.maxSessions}> [--json]`;
async function withMaxChannels(value: unknown, count: number) {
  if (
    !Number.isSafeInteger(count) ||
    count < 1 ||
    count > BATCH_SESSION_DEFAULTS.maxSessions
  )
    throw new AutoSettingsError(MAX_CHANNELS_USAGE);
  if (!parseBuyerSelectionConfig(value).session)
    throw new AutoSettingsError(
      'Set a channel policy before limiting open channels.',
    );
  const raw = record(value);
  const next = {
    ...raw,
    session: { ...record(raw.session), maxChannels: count },
  };
  parseBuyerSelectionConfig(next);
  return next;
}
export function setBuyerMaxChannels(
  environment: HomeEnvironment,
  count: number,
) {
  return updateStoppedBuyer(environment, (raw) => withMaxChannels(raw, count));
}

export const MAX_SPEND_USAGE =
  'Usage: gyblos buyer max <USDC per answer> [--json]';
const MAX_SPEND_ABOVE_DEPOSIT =
  'The maximum per response exceeds the channel deposit.';
const MAX_SPEND_PATTERN = /^(0|[1-9][0-9]*)(\.[0-9]{1,6})?$/;
export function maxSpendAtomic(text: string | undefined): string {
  if (text === undefined || !MAX_SPEND_PATTERN.test(text))
    throw new AutoSettingsError(MAX_SPEND_USAGE);
  try {
    return usdcToAtomic(text).toString();
  } catch {
    throw new AutoSettingsError(MAX_SPEND_ABOVE_DEPOSIT);
  }
}
async function withMaxSpend(value: unknown, atomic: string) {
  const current = parseBuyerSelectionConfig(value);
  if (atomic === '0' && current.discovery?.paidAuto)
    throw new AutoSettingsError(
      'Turn off paid Auto before setting the spending maximum to 0: gyblos buyer auto off.',
    );
  const deposit =
    current.session?.depositAtomic ?? BATCH_SESSION_DEFAULTS.maxDepositAtomic;
  if (BigInt(atomic) > BigInt(deposit))
    throw new AutoSettingsError(MAX_SPEND_ABOVE_DEPOSIT);
  const raw = record(value);
  const next = {
    ...raw,
    request: { ...record(raw.request), maxAtomic: atomic },
  };
  parseBuyerSelectionConfig(next);
  return next;
}
export function setBuyerMaxSpend(environment: HomeEnvironment, atomic: string) {
  return updateStoppedBuyer(environment, (raw) => withMaxSpend(raw, atomic));
}

export function setBuyerChannelTerms(
  environment: HomeEnvironment,
  terms: BuyerChannelTerms,
) {
  return updateStoppedBuyer(environment, (raw) =>
    withChannelTerms(raw, terms, environment),
  );
}
