import { LOCALHOST, ROUTES } from '@gyblos/config';
import { BUYER_API } from '@gyblos/protocol/buyer-api';
import {
  BUYER_API_KEYS,
  keyObject,
  parseBuyerApiKeysSnapshot,
  type BuyerApiKeysSnapshot,
  type BuyerApiKeySummary,
  type BuyerKeyScope,
} from '@gyblos/protocol/buyer-api-keys';

import {
  parseAgentSetupPreview,
  type AgentSetupPreview,
} from './agent-setup-model';
import { usdcMint } from './network/model';
import { x402ShortAmount } from './x402-model';
import { USDC_AGENT_ERRORS, USDC_API } from './x402/constants';

export {
  USDC_AGENT_ERRORS,
  USDC_AGENT_SETUP,
  USDC_API,
  USDC_API_ACTION,
  USDC_API_DIAGNOSTIC_CODE_LEVELS,
  USDC_API_DIAGNOSTIC_CODES,
  USDC_API_DIAGNOSTIC_PHASES,
  USDC_API_DIAGNOSTICS,
  type UsdcApiAction,
} from './x402/constants';
export interface UsdcApiState {
  snapshot: BuyerApiKeysSnapshot | null;
  policyId: string | null;
  url: string | null;
  model: string | null;
  copyable: string[];
  error: string | null;
  keyFileUnsaved: boolean;
  setup?: AgentSetupPreview;
}
export function emptyUsdcApi(): UsdcApiState {
  return {
    snapshot: null,
    policyId: null,
    url: null,
    model: null,
    copyable: [],
    error: null,
    keyFileUnsaved: false,
  };
}
export function parseUsdcApiState(input: unknown): UsdcApiState {
  const row = keyObject(input, [
    'snapshot',
    'policyId',
    'url',
    'model',
    'copyable',
    'error',
    'keyFileUnsaved',
    ...(input && typeof input === 'object' && Object.hasOwn(input, 'setup')
      ? ['setup']
      : []),
  ]);
  if (row.error !== null && typeof row.error !== 'string')
    throw new Error('Invalid API status');
  if (typeof row.keyFileUnsaved !== 'boolean')
    throw new Error('Invalid API status');
  if (
    !Array.isArray(row.copyable) ||
    row.copyable.length > BUYER_API_KEYS.MAX_KEYS ||
    !row.copyable.every((id): id is string => typeof id === 'string')
  )
    throw new Error('Invalid API status');
  if (row.snapshot === null) {
    if (
      row.policyId !== null ||
      row.url !== null ||
      row.model !== null ||
      row.copyable.length ||
      row.keyFileUnsaved ||
      row.setup !== undefined
    )
      throw new Error('Invalid API status');
    return { ...emptyUsdcApi(), error: row.error };
  }
  const snapshot = parseBuyerApiKeysSnapshot(row.snapshot);
  if (
    typeof row.policyId !== 'string' ||
    !BUYER_API.POLICY_PATTERN.test(row.policyId) ||
    typeof row.url !== 'string' ||
    typeof row.model !== 'string' ||
    !row.model ||
    row.model.length > BUYER_API_KEYS.MAX_BINDING
  )
    throw new Error('Invalid API status');
  const url = new URL(row.url);
  if (
    url.protocol !== 'http:' ||
    url.hostname !== LOCALHOST ||
    !url.port ||
    url.pathname !== ROUTES.agentBase ||
    url.username ||
    url.password ||
    url.hash ||
    url.search ||
    row.copyable.some(
      (id) => !snapshot.keys.some((key) => key.id === id && !key.revoked),
    )
  )
    throw new Error('Invalid API status');
  return {
    snapshot,
    policyId: row.policyId,
    url: url.href,
    model: row.model,
    copyable: row.copyable,
    error: row.error,
    keyFileUnsaved: row.keyFileUnsaved,
    ...(row.setup !== undefined
      ? { setup: parseAgentSetupPreview(row.setup) }
      : {}),
  };
}

export function usdcApiNotice(state: UsdcApiState) {
  return (
    state.error ?? (state.keyFileUnsaved ? USDC_AGENT_ERRORS.KEY_UNSAVED : null)
  );
}

export function usdcApiAmount(atomic: string, scope: BuyerKeyScope) {
  if (!usdcMint(scope.mint)) return atomic + ' atomic units';
  return x402ShortAmount(atomic, scope) + ' USDC';
}
export function usdcApiKeyBadge(state: UsdcApiState, key: BuyerApiKeySummary) {
  return key.revoked
    ? 'Revoked'
    : !state.snapshot || state.error || state.snapshot.blocked
      ? 'Needs review'
      : key.limitAtomic === '0'
        ? 'Free only'
        : key.spentAtomic === key.limitAtomic
          ? 'Paid limit reached'
          : 'Active';
}

export function usdcApiKeyPreview(key: BuyerApiKeySummary) {
  return BUYER_API_KEYS.TOKEN_PREFIX + USDC_API.KEY_MASK + (key.hint ?? '');
}
export function usdcApiKeyListDetail(
  state: UsdcApiState,
  key: BuyerApiKeySummary,
) {
  if (!state.snapshot || state.error || state.snapshot.blocked)
    return 'Status unavailable';
  const scope = state.snapshot.scope;
  return `${usdcApiAmount(key.spentAtomic, scope)} / ${usdcApiAmount(key.limitAtomic, scope)} · ${usdcApiKeyBadge(state, key)}`;
}
