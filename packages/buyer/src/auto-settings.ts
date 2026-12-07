import {
  batchSessionPathsIn,
  ROLE_FILES,
  rolePathIn,
  type HomeEnvironment,
} from '@gyblos/config';
import { checkBuyerInit } from '@gyblos/node/buyer-init';
import {
  CHANNEL_WHEN_EXHAUSTED,
  type ChannelWhenExhausted,
} from '@gyblos/node/buyer-init-constants';
import { withStoppedBuyer } from '@gyblos/node/buyer-runtime';
import { inspectBatchSession } from '@gyblos/payments-upto/batch-session';
import { buyerAtomic } from '@gyblos/protocol/buyer-api';
import { P2P_ROLES } from '@gyblos/protocol/constants';
import type { TokenPricesV2 } from '@gyblos/protocol/control-types';
import { SESSION_STATES } from '@gyblos/protocol/payment-session';
import { acquireProcessLock } from '@gyblos/runtime/private-file';

import {
  readBuyerConfigDocument,
  writeBuyerConfigDocument,
} from './buyer-config-file';
import { parseBuyerSelectionConfig } from './selection-config';

export class AutoSettingsError extends Error {}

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
      request: { ...record(raw.request), priceCeilings: prices },
    }),
  };
  parseBuyerSelectionConfig(next);
  return next;
}

async function storedOpenChannel(environment: HomeEnvironment) {
  const stored = await inspectBatchSession(
    batchSessionPathsIn(environment, P2P_ROLES.BUYER),
  ).catch(() => undefined);
  if (
    !stored ||
    stored.notCreated ||
    stored.openingReturned ||
    stored.openingPending ||
    stored.pending ||
    stored.recoverable ||
    stored.snapshot.state !== SESSION_STATES.OPEN ||
    !stored.snapshot.channelId ||
    Date.now() >= stored.terms.expiresAt
  )
    throw new AutoSettingsError(
      'Existing-channel-only mode needs an open, unexpired funded channel.',
    );
  return stored.snapshot.channelId;
}

export type BuyerWhenExhaustedSetting =
  | { mode: typeof CHANNEL_WHEN_EXHAUSTED.CONTINUE; budgetAtomic: string }
  | { mode: typeof CHANNEL_WHEN_EXHAUSTED.ASK }
  | { mode: typeof CHANNEL_WHEN_EXHAUSTED.STOP };

async function withWhenExhausted(
  value: unknown,
  setting: BuyerWhenExhaustedSetting,
  environment: HomeEnvironment,
) {
  const config = parseBuyerSelectionConfig(value);
  if (!config.session)
    throw new AutoSettingsError(
      'Set a channel policy before configuring exhausted-channel behavior.',
    );
  if (config.session.totalDepositAtomic !== undefined)
    throw new AutoSettingsError(
      'Exhausted-channel behavior requires single-channel mode.',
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
  delete session.renewalBudgetAtomic;
  delete session.fundedChannelId;
  session.whenExhausted = setting.mode;
  if (setting.mode === CHANNEL_WHEN_EXHAUSTED.CONTINUE)
    session.renewalBudgetAtomic = setting.budgetAtomic;
  if (setting.mode === CHANNEL_WHEN_EXHAUSTED.STOP)
    session.fundedChannelId = await storedOpenChannel(environment);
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
        throw new AutoSettingsError('Run `gyblos buyer init` first.');
      const document = await readBuyerConfigDocument(environment);
      if (!document) throw new AutoSettingsError('Missing buyer settings.');
      const next = await update(document.value);
      await lock.verify();
      await writeBuyerConfigDocument(document.path, next);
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
    withWhenExhausted(raw, setting, environment),
  );
}

export type { ChannelWhenExhausted };
