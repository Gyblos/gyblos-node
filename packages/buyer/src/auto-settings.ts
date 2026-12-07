import {
  batchPoolPathsIn,
  batchSessionPathsIn,
  ROLE_FILES,
  rolePathIn,
  type HomeEnvironment,
} from '@gyblos/config';
import {
  BATCH_SESSION_DEFAULTS,
  channelDepositInRange,
} from '@gyblos/config/batch-session';
import { checkBuyerInit } from '@gyblos/node/buyer-init';
import { withStoppedBuyer } from '@gyblos/node/buyer-runtime';
import { atomicToUsdc } from '@gyblos/node/node-config-price';
import {
  inspectBatchPool,
  inspectBatchSession,
} from '@gyblos/payments-upto/batch-session';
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

async function withRenewalBudget(
  value: unknown,
  budget: string | null,
  environment: HomeEnvironment,
) {
  const config = parseBuyerSelectionConfig(value);
  if (!config.session)
    throw new AutoSettingsError(
      'Set a channel policy before configuring a renewal budget.',
    );
  if (
    budget !== null &&
    (config.session.totalDepositAtomic !== undefined ||
      BigInt(budget) < BigInt(config.session.depositAtomic))
  )
    throw new AutoSettingsError(
      'A renewal budget requires single-channel mode and sufficient authority for one deposit.',
    );
  const raw = record(value);
  const session = record(raw.session);
  if (budget === null) {
    delete session.renewalBudgetAtomic;
    if (config.session.renewalBudgetAtomic) {
      const stored = await inspectBatchSession(
        batchSessionPathsIn(environment, P2P_ROLES.BUYER),
      ).catch(() => undefined);
      if (
        stored?.snapshot.state === SESSION_STATES.OPEN &&
        stored.snapshot.channelId
      )
        session.fundedChannelId = stored.snapshot.channelId;
    }
  } else {
    delete session.fundedChannelId;
    session.renewalBudgetAtomic = budget;
  }
  const next = { ...raw, session };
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
    () => [],
  );
  if (
    rows.some(
      ({ stored, terms }) =>
        stored &&
        !stored.notCreated &&
        stored.snapshot.state === SESSION_STATES.OPEN &&
        Date.now() < terms.expiresAt &&
        BigInt(terms.depositAtomic) > BigInt(depositAtomic),
    )
  )
    throw new AutoSettingsError(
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
      throw new AutoSettingsError(
        'The maximum per response exceeds the channel deposit.',
      );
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

async function withExistingChannelOnly(
  value: unknown,
  enabled: boolean,
  environment: HomeEnvironment,
) {
  const config = parseBuyerSelectionConfig(value);
  if (!config.session)
    throw new AutoSettingsError(
      'Set a channel policy before restricting the buyer to one channel.',
    );
  const raw = record(value);
  const session = record(raw.session);
  if (!enabled) delete session.fundedChannelId;
  else if (
    config.session.totalDepositAtomic !== undefined ||
    config.session.renewalBudgetAtomic !== undefined
  )
    throw new AutoSettingsError(
      'Existing-channel-only mode requires single-channel mode without a renewal budget.',
    );
  else session.fundedChannelId = await storedOpenChannel(environment);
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

export function setBuyerRenewalBudget(
  environment: HomeEnvironment,
  budget: string | null,
) {
  return updateStoppedBuyer(environment, (raw) =>
    withRenewalBudget(raw, budget, environment),
  );
}

export function setBuyerChannelTerms(
  environment: HomeEnvironment,
  terms: BuyerChannelTerms,
) {
  return updateStoppedBuyer(environment, (raw) =>
    withChannelTerms(raw, terms, environment),
  );
}

export function setBuyerExistingChannelOnly(
  environment: HomeEnvironment,
  enabled: boolean,
) {
  return updateStoppedBuyer(environment, (raw) =>
    withExistingChannelOnly(raw, enabled, environment),
  );
}
