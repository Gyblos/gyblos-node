import { NODE_ERROR_CODES } from '@gyblos/node/constants';

import type { loadBuyerSelectionConfig } from './buyer-config-file';
import {
  BUYER_SELECTION_CODES,
  FREE_BUYER_STARTUP,
  type FreeBuyerStartupReason,
} from './constants';

type SelectionConfig = NonNullable<
  Awaited<ReturnType<typeof loadBuyerSelectionConfig>>
>;

export type SelectionOverrides = {
  pinnedNodeId?: string;
  automaticChannels?: boolean;
};

export function mergeSelectionOverrides(
  config: SelectionConfig,
  overrides: SelectionOverrides | undefined,
): SelectionConfig {
  if (overrides === undefined) return config;
  return {
    ...config,
    ...(overrides.pinnedNodeId !== undefined
      ? {
          pinnedNodeId: overrides.pinnedNodeId,
          ...(config.pinnedNodeId !== undefined && { filePinned: true }),
        }
      : {}),
    ...(overrides.automaticChannels !== undefined && config.session
      ? {
          session: {
            ...config.session,
            automaticChannels: overrides.automaticChannels,
          },
        }
      : {}),
  };
}

export function unknownPinnedSeller(
  config: SelectionConfig,
  overrides: SelectionOverrides | undefined,
): boolean {
  return (
    overrides?.pinnedNodeId !== undefined &&
    config.sellers.length > 0 &&
    !config.sellers.some((seller) => seller.nodeId === overrides.pinnedNodeId)
  );
}

export function selectionStateReason(error: unknown): FreeBuyerStartupReason {
  const code = (error as { code?: string }).code;
  if (code === BUYER_SELECTION_CODES.DISCOVERY_STATE)
    return FREE_BUYER_STARTUP.DISCOVERY_STATE;
  if (
    code === BUYER_SELECTION_CODES.IDENTITY ||
    code === BUYER_SELECTION_CODES.IDENTITY_STATE ||
    code === NODE_ERROR_CODES.IDENTITY_STATE_UNAVAILABLE
  )
    return FREE_BUYER_STARTUP.IDENTITY_STATE;
  if (code === BUYER_SELECTION_CODES.INVALID)
    return FREE_BUYER_STARTUP.STATS_INVALID;
  return FREE_BUYER_STARTUP.UNKNOWN;
}
