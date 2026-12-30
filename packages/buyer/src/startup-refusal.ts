import { FREE_OUTPUT_TOKENS, ROLE_FILES } from '@gyblos/config';
import { batchPoolPathsIn } from '@gyblos/config/home-payments';
import { repairBuyerConfig } from '@gyblos/node/buyer-config-file';
import { NODE_ERROR_CODES } from '@gyblos/node/constants';
import { NodeError } from '@gyblos/node/errors';
import { loadRole, nodeSecret, rolePath } from '@gyblos/node/roles';
import { P2P_ROLES, REASONING_LEVELS } from '@gyblos/protocol/constants';
import type { ProcessLock } from '@gyblos/runtime/private-file';

import { loadBuyerSelectionConfig } from './buyer-config-file';
import {
  BUYER_SELECTION_CODES,
  FREE_BUYER_STARTUP,
  PAID_BUYER,
  type FreeBuyerStartupReason,
} from './constants';
import { hiddenValues } from './hidden-values';
import { blockedHomeLock } from './home-locks';
import { finishPaidToken, paidToken } from './paid-token';
import { BuyerSelectionError } from './selection-config';
import {
  mergeSelectionOverrides,
  selectionStateReason,
  unknownPinnedSeller,
  type SelectionOverrides,
} from './selection-overrides';
import { prepareConfiguredBuyerSelection } from './selection-runtime';

export class FreeBuyerStartupError extends Error {
  constructor(readonly reason: FreeBuyerStartupReason) {
    super(reason);
    this.name = 'FreeBuyerStartupError';
  }
}
export const refuse = (reason: FreeBuyerStartupReason): never => {
  throw new FreeBuyerStartupError(reason);
};

export async function finishBuyerFiles(held: ProcessLock) {
  await repairBuyerConfig(process.env);
  const path = rolePath(P2P_ROLES.BUYER, PAID_BUYER.tokenFile);
  const { runtimeLock } = batchPoolPathsIn(process.env);
  await finishPaidToken(path, runtimeLock, held).catch(() =>
    refuse(FREE_BUYER_STARTUP.PAID_TOKEN),
  );
}

export async function endpointToken() {
  try {
    return await paidToken(rolePath(P2P_ROLES.BUYER, PAID_BUYER.tokenFile));
  } catch {
    return refuse(FREE_BUYER_STARTUP.PAID_TOKEN);
  }
}

export async function buyerHiddenValues() {
  try {
    return await hiddenValues(
      rolePath(P2P_ROLES.BUYER, ROLE_FILES.buyerHiddenValues),
    );
  } catch {
    return refuse(FREE_BUYER_STARTUP.HIDDEN_VALUES);
  }
}

export async function buyerRole() {
  try {
    return await loadRole(P2P_ROLES.BUYER);
  } catch (error) {
    return refuse(
      (error as NodeJS.ErrnoException).code === 'ENOENT'
        ? FREE_BUYER_STARTUP.ROLE_MISSING
        : FREE_BUYER_STARTUP.ROLE_INVALID,
    );
  }
}
async function selectionConfig() {
  try {
    return await loadBuyerSelectionConfig(process.env);
  } catch (error) {
    if (
      error instanceof BuyerSelectionError &&
      (error.code === BUYER_SELECTION_CODES.SESSION_REQUIRED ||
        error.code === BUYER_SELECTION_CODES.DEPOSIT_MINIMUM ||
        error.code === BUYER_SELECTION_CODES.CHANNEL_ID_RETIRED ||
        error.code === BUYER_SELECTION_CODES.TOTAL_DEPOSIT_RETIRED)
    )
      return refuse(error.code);
    return refuse(FREE_BUYER_STARTUP.SELECTION_INVALID);
  }
}
export async function buyerSelection(
  overrides?: SelectionOverrides,
  recoveryOnly = false,
) {
  const config =
    (await selectionConfig()) ?? refuse(FREE_BUYER_STARTUP.SELECTION_MISSING);
  const merged = mergeSelectionOverrides(config, overrides);
  if (unknownPinnedSeller(merged, overrides))
    return refuse(FREE_BUYER_STARTUP.SELLER_UNKNOWN);
  if (!recoveryOnly && (await blockedHomeLock(process.env, merged)))
    throw new NodeError(NODE_ERROR_CODES.BUYER_RUNTIME_UNAVAILABLE);
  try {
    return await prepareConfiguredBuyerSelection(process.env, merged);
  } catch (error) {
    return refuse(selectionStateReason(error));
  }
}
export function checkFreeRequest(
  request: Awaited<ReturnType<typeof buyerSelection>>['config']['request'],
) {
  if (request.maxTokens > FREE_OUTPUT_TOKENS.max)
    refuse(FREE_BUYER_STARTUP.MAX_TOKENS);
  if (
    request.reasoning !== REASONING_LEVELS.OFF ||
    request.lowestReasoning !== null
  )
    refuse(FREE_BUYER_STARTUP.REASONING);
}
export async function listenOrRefuse<T>(listen: () => Promise<T>) {
  try {
    return await listen();
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'EADDRINUSE')
      refuse(FREE_BUYER_STARTUP.PORT_IN_USE);
    throw error;
  }
}
export async function buyerNodeSecret() {
  try {
    return await nodeSecret(P2P_ROLES.BUYER);
  } catch {
    return refuse(FREE_BUYER_STARTUP.NODE_KEY);
  }
}
