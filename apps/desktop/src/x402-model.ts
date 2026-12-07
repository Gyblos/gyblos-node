// Public spending metadata only; no credentials, signed payloads or RPC configuration.
import { isSignature } from '@solana/kit';

import {
  DEVNET,
  DEVNET_USDC,
  SOLANA_NETWORKS,
  type SolanaNetwork,
} from '@gyblos/config/network';
import {
  sessionApproval,
  type SessionApproval,
} from '@gyblos/node/session-accounting';
import {
  BUYER_API,
  BUYER_SIDECAR_EXIT,
  buyerAtomic,
  parseBuyerApiPolicy,
  type BuyerApiPolicy,
} from '@gyblos/protocol/buyer-api';
import { MODEL_IDS } from '@gyblos/protocol/constants';

import { isSellerLabel } from './catalog/model';
import {
  parseChannelSettings,
  parseContinued,
  type ChannelContinued,
  type ChannelSettings,
} from './channel-settings';
import {
  CHAT_FAILURE,
  chatFailureReason,
  type ChatFailureReason,
} from './constants';
import { recordNetwork, usdcMint, usdcNetwork } from './network/model';
import { parseResponseMetrics, type ResponseMetrics } from './response-metrics';
import { DESKTOP_X402 } from './x402/constants';

export {
  DESKTOP_X402,
  PAYER_REBIND,
  X402_ACTION,
  type PayerRebind,
} from './x402/constants';
export interface X402Record {
  id: string;
  sessionId: string;
  at: number;
  chargeAtomic: string;
  transaction: string | null;
  sessionApproval?: SessionApproval;
  selectedModel?: string;
  free: boolean;
  policy: BuyerApiPolicy;
}
export interface X402Summary {
  available: boolean;
  active: boolean;
  blocked: boolean;
  sessionId: string | null;
  policy: BuyerApiPolicy | null;
  limitAtomic: string;
  spentAtomic: string;
  records: X402Record[];
}
export function emptyX402(): X402Summary {
  return {
    available: true,
    active: false,
    blocked: false,
    sessionId: null,
    policy: null,
    limitAtomic: '0',
    spentAtomic: '0',
    records: [],
  };
}
export function buyerBalanceStatus(
  checking: boolean,
  state: Pick<X402Result, 'summary' | 'error'> | undefined,
  hasPayer: boolean,
) {
  if (checking) return 'Checking…';
  if (hasPayer) return 'No reading';
  return state?.summary.available && !state.error ? 'No payer' : 'No status';
}

export function chatBudgetReady(
  active: boolean,
  selectedOffer: boolean,
  freeOnly: boolean,
  automatic: boolean,
  maximum: string,
) {
  return active || selectedOffer || freeOnly || (automatic && maximum !== '0');
}
export function paidSellerLimitNotice(
  policy: BuyerApiPolicy | null,
  budget: X402Summary,
  modelId: string,
) {
  if (budget.blocked)
    return 'Review the unfinished payment in Payments before sending another message.';
  if (!policy)
    return 'Connect the local buyer in Payments to use a paid seller.';
  if (policy.maxAtomic === '0')
    return 'Select the seller and set a maximum per response in the app.';
  if (!policy.depositAtomic || !policy.lifetimeMs || !usdcMint(policy.mint))
    return 'Connect a buyer with a USDC payment channel configured in Payments.';
  if (modelId !== MODEL_IDS.QWEN3_0_6B)
    return 'This model is unavailable for paid chat because its token counts cannot be verified.';
  if (!budget.active) return undefined;
  if (budget.policy?.policyId !== policy.policyId)
    return 'Finish the previous chat budget in Payments before using this buyer.';
  if (
    BigInt(budget.limitAtomic) - BigInt(budget.spentAtomic) <
    BigInt(policy.maxAtomic)
  )
    return 'Increase the budget in Payments. The remaining balance must cover the per-request maximum.';
  return undefined;
}
export class PaidSellerLimitError extends Error {}
export class StaleSellerOffer extends PaidSellerLimitError {}
export function channelTermsRefusal(code: number | null) {
  if (code !== BUYER_SIDECAR_EXIT.OPEN_CHANNEL_DEPOSIT) return undefined;
  return new PaidSellerLimitError(
    'Wait for the open channel to close before lowering the deposit below it.',
  );
}
export function x402Id(value: unknown): value is string {
  return (
    typeof value === 'string' &&
    value.length > 0 &&
    value.length <= DESKTOP_X402.MAX_ID &&
    /^[a-zA-Z0-9-]+$/.test(value)
  );
}
export function x402Policy(input: unknown) {
  const policy = parseBuyerApiPolicy(input);
  if (policy.network !== DEVNET && !usdcNetwork(policy))
    throw new Error('Only Solana devnet and mainnet USDC are supported');
  return policy;
}
export function spendingPolicy(input: unknown) {
  const {
    autoRoutes: _routes,
    autoPrices: _prices,
    paidAuto: _auto,
    totalDepositAtomic: _poolLimit,
    ...policy
  } = x402Policy(input);
  return policy;
}
export function x402Explorer(transaction: string, network: SolanaNetwork) {
  if (!x402Signature(transaction)) throw new Error('Invalid transaction');
  return (
    DESKTOP_X402.EXPLORER +
    transaction +
    (network === SOLANA_NETWORKS.MAINNET ? '' : '?cluster=devnet')
  );
}
export function x402PolicyExplorer(
  transaction: string,
  policy: Pick<BuyerApiPolicy, 'network'>,
) {
  return x402Explorer(transaction, recordNetwork(policy.network));
}
export function x402Signature(value: string) {
  return isSignature(value);
}
function parseRecord(input: unknown): X402Record {
  if (!input || typeof input !== 'object') throw new Error('Invalid payment');
  const record = input as Record<string, unknown>;
  const approval =
    record.sessionApproval === undefined
      ? undefined
      : sessionApproval(record.sessionApproval);
  if (
    (record.selectedModel !== undefined &&
      (!approval ||
        typeof record.selectedModel !== 'string' ||
        !record.selectedModel.length ||
        record.selectedModel.length > BUYER_API.MAX_MODEL_LENGTH)) ||
    (approval &&
      (record.free ||
        record.transaction !== null ||
        record.chargeAtomic !== approval.approvedAtomic)) ||
    !x402Id(record.id) ||
    !x402Id(record.sessionId) ||
    typeof record.at !== 'number' ||
    !Number.isSafeInteger(record.at) ||
    record.at < 0 ||
    !buyerAtomic(record.chargeAtomic) ||
    typeof record.free !== 'boolean' ||
    (record.transaction !== null &&
      (typeof record.transaction !== 'string' ||
        !x402Signature(record.transaction))) ||
    (record.free
      ? record.transaction !== null || record.chargeAtomic !== '0'
      : !approval && record.transaction === null)
  )
    throw new Error('Invalid payment');
  return {
    id: record.id,
    ...(approval && { sessionApproval: approval }),
    ...(typeof record.selectedModel === 'string' && {
      selectedModel: record.selectedModel,
    }),
    sessionId: record.sessionId,
    at: record.at,
    chargeAtomic: record.chargeAtomic,
    transaction: record.transaction,
    free: record.free,
    policy: spendingPolicy(record.policy),
  };
}
export function parseX402Summary(input: unknown): X402Summary {
  if (!input || typeof input !== 'object') throw new Error('Invalid session');
  const value = input as Record<string, unknown>;
  if (
    typeof value.available !== 'boolean' ||
    typeof value.active !== 'boolean' ||
    typeof value.blocked !== 'boolean' ||
    !buyerAtomic(value.limitAtomic) ||
    !buyerAtomic(value.spentAtomic) ||
    (value.sessionId !== null && !x402Id(value.sessionId)) ||
    !Array.isArray(value.records) ||
    value.records.length > DESKTOP_X402.MAX_RECORDS
  )
    throw new Error('Invalid session');
  const policy = value.policy === null ? null : spendingPolicy(value.policy);
  const records: X402Record[] = value.records.map(parseRecord);
  if (
    BigInt(value.spentAtomic) > BigInt(value.limitAtomic) ||
    ((value.active || value.sessionId !== null) && !policy) ||
    (value.active && value.sessionId === null) ||
    new Set(records.map((record) => record.id)).size !== records.length ||
    records.some(
      (record) => BigInt(record.chargeAtomic) > BigInt(record.policy.maxAtomic),
    )
  )
    throw new Error('Invalid budget');
  const currentRecords = records.filter(
    (record) => record.sessionId === value.sessionId,
  );
  if (
    currentRecords.some(
      (record) => JSON.stringify(record.policy) !== JSON.stringify(policy),
    ) ||
    currentRecords.reduce(
      (total, record) => total + BigInt(record.chargeAtomic),
      0n,
    ) !== BigInt(value.spentAtomic)
  )
    throw new Error('Invalid budget');
  return {
    available: value.available,
    active: value.active,
    blocked: value.blocked,
    sessionId: value.sessionId,
    policy,
    limitAtomic: value.limitAtomic,
    spentAtomic: value.spentAtomic,
    records,
  };
}
export function effectiveX402Policy(
  summary: X402Summary,
  connected: BuyerApiPolicy | null,
) {
  return summary.active || summary.blocked
    ? (summary.policy ?? connected)
    : connected;
}
export function x402Asset(policy: Pick<BuyerApiPolicy, 'mint'>) {
  if (policy.mint === DEVNET_USDC) return 'USDC · devnet';
  return usdcMint(policy.mint) ? 'USDC · mainnet' : 'test-token atomic units';
}
export function x402Amount(
  atomic: string,
  policy: Pick<BuyerApiPolicy, 'mint'>,
) {
  if (!usdcMint(policy.mint)) return atomic;
  const scale = BigInt(DESKTOP_X402.AMOUNT_SCALE);
  return (
    String(BigInt(atomic) / scale) +
    '.' +
    String(BigInt(atomic) % scale).padStart(DESKTOP_X402.ATOMIC_DECIMALS, '0')
  );
}
export function x402StatAmount(
  atomic: string,
  policy: Pick<BuyerApiPolicy, 'mint'>,
) {
  if (!usdcMint(policy.mint)) return atomic + ' ' + x402Asset(policy);
  return x402ShortAmount(atomic, policy) + ' USDC';
}
export function x402ShortAmount(
  atomic: string,
  policy: Pick<BuyerApiPolicy, 'mint'>,
) {
  const [whole = '', fraction] = x402Amount(atomic, policy).split('.');
  const decimals = fraction?.replace(/0+$/, '');
  return decimals ? whole + '.' + decimals : whole;
}
export function x402BudgetInput(
  value: string,
  policy: Pick<BuyerApiPolicy, 'mint'>,
) {
  if (!usdcMint(policy.mint)) {
    if (!buyerAtomic(value))
      throw new Error('Enter a whole number of atomic units');
    return value;
  }
  if (!/^(0|[1-9][0-9]*)(\.[0-9]{1,6})?$/.test(value))
    throw new Error('Enter a valid amount');
  const [whole, fraction = ''] = value.split('.');
  const atomic =
    BigInt(whole!) * BigInt(DESKTOP_X402.AMOUNT_SCALE) +
    BigInt(fraction.padEnd(DESKTOP_X402.ATOMIC_DECIMALS, '0'));
  if (!buyerAtomic(String(atomic))) throw new Error('Budget is too large');
  return String(atomic);
}
export interface X402Result {
  failureReason?: ChatFailureReason;
  seller?: string;
  canCheckChannels?: true;
  channels?: ChannelSettings;
  summary: X402Summary;
  policy: BuyerApiPolicy | null;
  reply?: {
    text: string;
    model: string;
    metrics?: ResponseMetrics;
    continued?: ChannelContinued;
  };
  error?: string;
}
export interface X402Progress {
  id: string;
  text: string;
}
export function parseX402Progress(input: unknown): X402Progress | null {
  if (!input || typeof input !== 'object' || Array.isArray(input)) return null;
  const value = input as Record<string, unknown>;
  if (
    !x402Id(value.id) ||
    typeof value.text !== 'string' ||
    value.text.length > DESKTOP_X402.MAX_RESPONSE ||
    new TextEncoder().encode(value.text).byteLength > DESKTOP_X402.MAX_RESPONSE
  )
    return null;
  return { id: value.id, text: value.text };
}
export function parseX402Result(input: unknown): X402Result {
  if (!input || typeof input !== 'object') throw new Error('Buyer unavailable');
  const value = input as Record<string, unknown>;
  const channels = parseChannelSettings(value.channels);
  const result: X402Result = {
    ...(channels && { channels }),
    ...(value.canCheckChannels === true && { canCheckChannels: true }),
    summary: parseX402Summary(value.summary),
    policy: value.policy === null ? null : x402Policy(value.policy),
  };
  if (value.error !== undefined) {
    if (
      typeof value.error !== 'string' ||
      value.error.length > DESKTOP_X402.MAX_PROMPT
    )
      throw new Error('Invalid buyer error');
    result.error = value.error;
    const reason = chatFailureReason(value.failureReason);
    if (reason) result.failureReason = reason;
    if (isSellerLabel(value.seller)) result.seller = value.seller;
  } else if (
    value.failureReason === CHAT_FAILURE.NOT_SENT &&
    !result.summary.blocked
  ) {
    result.failureReason = CHAT_FAILURE.NOT_SENT;
  }
  if (value.reply !== undefined) {
    if (!value.reply || typeof value.reply !== 'object')
      throw new Error('Invalid reply');
    const reply = value.reply as Record<string, unknown>;
    if (
      typeof reply.text !== 'string' ||
      reply.text.length > DESKTOP_X402.MAX_RESPONSE ||
      typeof reply.model !== 'string' ||
      reply.model.length > BUYER_API.MAX_MODEL_LENGTH
    )
      throw new Error('Invalid reply');
    const metrics = parseResponseMetrics(reply.metrics);
    const continued =
      reply.continued === undefined
        ? undefined
        : parseContinued(reply.continued);
    result.reply = {
      text: reply.text,
      model: reply.model,
      ...(metrics ? { metrics } : {}),
      ...(continued && { continued }),
    };
  }
  return result;
}
