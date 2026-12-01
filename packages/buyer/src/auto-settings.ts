import {
  batchSessionPathsIn,
  ROLE_FILES,
  rolePathIn,
  type HomeEnvironment,
} from '@gyblos/config';
import { checkBuyerInit } from '@gyblos/node/buyer-init';
import { withStoppedBuyer } from '@gyblos/node/buyer-runtime';
import { inspectBatchSession } from '@gyblos/payments-upto/batch-session';
import { P2P_ROLES } from '@gyblos/protocol/constants';
import type { TokenPricesV2 } from '@gyblos/protocol/control-types';
import { SESSION_STATES } from '@gyblos/protocol/payment-session';
import {
  acquireProcessLock,
  readPrivateFile,
  writePrivateFile,
} from '@gyblos/runtime/private-file';

import { BUYER_SELECTION } from './constants';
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
      const { path, exists } = await checkBuyerInit(environment);
      if (!exists)
        throw new AutoSettingsError('Run `gyblos buyer init` first.');
      const data = await readPrivateFile(path, BUYER_SELECTION.maxConfigBytes);
      if (!data) throw new AutoSettingsError('Missing buyer settings.');
      const next = await update(JSON.parse(data));
      await lock.verify();
      await writePrivateFile(
        path,
        JSON.stringify(next, null, 2) + '\n',
        BUYER_SELECTION.maxConfigBytes,
      );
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

export function setBuyerExistingChannelOnly(
  environment: HomeEnvironment,
  enabled: boolean,
) {
  return updateStoppedBuyer(environment, (raw) =>
    withExistingChannelOnly(raw, enabled, environment),
  );
}
