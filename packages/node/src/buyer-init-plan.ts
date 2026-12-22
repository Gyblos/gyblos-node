import {
  FREE_OUTPUT_TOKENS,
  IROH_RELAYS,
  LOOPBACK_HOST_NAMES,
} from '@gyblos/config';
import { BUYER_SESSION_DEFAULT_POLICY } from '@gyblos/config/batch-session';
import { solanaChain } from '@gyblos/config/chain';
import { SOLANA_NETWORKS, type SolanaNetwork } from '@gyblos/config/network';
import { SELLER_BADGES, SELLER_SELECTION_CODES } from '@gyblos/core/constants';
import {
  selectSellers,
  type SellerRequest,
} from '@gyblos/core/seller-selection';
import { MODEL } from '@gyblos/engine-ollama/model';
import {
  DATA_RETENTION,
  MODEL_IDS,
  REASONING_LEVELS,
} from '@gyblos/protocol/constants';
import {
  controlAddress,
  controlAtomic,
  controlHex,
  controlInteger,
  controlObject,
  controlText,
} from '@gyblos/protocol/control-validation';
import { assertConfiguredRelay } from '@gyblos/transport-iroh/endpoint';

import {
  BUYER_INIT_CODES,
  BUYER_INIT_FIELDS,
  BUYER_INIT_LIMITS,
  BUYER_INIT_MODES,
  CHANNEL_WHEN_EXHAUSTED,
  type BuyerInitField,
  type BuyerInitMode,
} from './buyer-init-constants';
import { usdcToAtomic } from './node-config-price';

export type BuyerInitAnswers = Record<BuyerInitField, string>;
export interface BuyerInitPlan {
  session: typeof BUYER_SESSION_DEFAULT_POLICY & {
    whenExhausted: typeof CHANNEL_WHEN_EXHAUSTED.CONTINUE;
  };
  request: SellerRequest;
  sellers: {
    owner: string;
    nodeId: string;
    relayUrl: string;
    directAddresses: string[];
    manualTrust: false;
  }[];
  // `open`: no seller was named, so the buyer uses any seller the index lists whose 8004 identity checks
  // out, within the authorized prices.
  discovery: { baseUrl: string; open?: true; paidAuto?: true };
  identity: { rpcUrl: string };
}
export class BuyerInitError extends Error {
  constructor(
    readonly code: (typeof BUYER_INIT_CODES)[keyof typeof BUYER_INIT_CODES],
    readonly field: BuyerInitField | null = null,
  ) {
    super(code);
    this.name = 'BuyerInitError';
  }
}
export function validateBuyerInitField(
  field: BuyerInitField,
  value: unknown,
): string {
  try {
    switch (field) {
      // Empty for any registered seller (open discovery); both or neither, checked by buildBuyerInit.
      case BUYER_INIT_FIELDS.SELLER_NODE_ID:
        return value === '' ? '' : controlHex(value);
      case BUYER_INIT_FIELDS.SELLER_OWNER:
        return value === '' ? '' : controlAddress(value);
      case BUYER_INIT_FIELDS.MAX_TOKENS: {
        const text = controlText(value);
        if (!/^[1-9][0-9]*$/.test(text))
          throw new BuyerInitError(BUYER_INIT_CODES.INVALID);
        controlInteger(Number(text), 1, FREE_OUTPUT_TOKENS.max);
        return text;
      }
      case BUYER_INIT_FIELDS.MAX_USDC: {
        const text = controlText(value, BUYER_INIT_LIMITS.inputCharacters);
        if (
          BigInt(atomic(text)) >
          BigInt(BUYER_SESSION_DEFAULT_POLICY.depositAtomic)
        )
          throw new BuyerInitError(BUYER_INIT_CODES.INVALID);
        return text;
      }
      case BUYER_INIT_FIELDS.INPUT_PRICE:
      case BUYER_INIT_FIELDS.OUTPUT_PRICE: {
        const text = controlText(value, BUYER_INIT_LIMITS.inputCharacters);
        atomic(text);
        return text;
      }
      case BUYER_INIT_FIELDS.RELAY_URL: {
        const url = safeUrl(value);
        assertConfiguredRelay(url);
        return url;
      }
      case BUYER_INIT_FIELDS.DISCOVERY_URL:
      case BUYER_INIT_FIELDS.RPC_URL:
        return safeUrl(value);
      case BUYER_INIT_FIELDS.VARIANT:
      case BUYER_INIT_FIELDS.QUANTIZATION:
        return value === '' ? '' : controlText(value);
      case BUYER_INIT_FIELDS.MODEL_ID:
        return controlText(value);
    }
  } catch {
    throw new BuyerInitError(BUYER_INIT_CODES.INVALID, field);
  }
}
export function buyerInitDefaults(
  network: SolanaNetwork = SOLANA_NETWORKS.DEVNET,
): BuyerInitAnswers {
  return {
    modelId: MODEL_IDS.QWEN3_0_6B,
    variant: '',
    quantization: buyerInitQuantization(MODEL_IDS.QWEN3_0_6B),
    maxTokens: String(FREE_OUTPUT_TOKENS.default),
    maxUsdc: '0',
    inputUsdcPerMtok: '0',
    outputUsdcPerMtok: '0',
    sellerOwner: '',
    sellerNodeId: '',
    relayUrl: IROH_RELAYS.urls[0]!,
    discoveryUrl: solanaChain(network).discoveryUrl,
    rpcUrl: solanaChain(network).rpcUrl,
  };
}
const buyerInitQuantization = (modelId: string) =>
  modelId === MODEL_IDS.QWEN3_0_6B ? MODEL.quantization : '';
export function answerBuyerInitField(
  answers: BuyerInitAnswers,
  key: BuyerInitField,
  value: string,
) {
  answers[key] = value;
  if (key === BUYER_INIT_FIELDS.MODEL_ID)
    answers.quantization = buyerInitQuantization(value);
}
function safeUrl(value: unknown) {
  const text = controlText(value, BUYER_INIT_LIMITS.inputCharacters);
  const url = new URL(text);
  if (
    url.username ||
    url.password ||
    url.search ||
    url.hash ||
    (url.protocol !== 'https:' &&
      !(
        url.protocol === 'http:' &&
        LOOPBACK_HOST_NAMES.some((host) => host === url.hostname)
      ))
  )
    throw new BuyerInitError(BUYER_INIT_CODES.INVALID);
  return text;
}
// Prices and the total ceiling use the same exact USDC scale; floating-point money is never used.
function atomic(value: unknown) {
  const text = controlText(value, BUYER_INIT_LIMITS.inputCharacters);
  return controlAtomic(usdcToAtomic(text).toString());
}
function request(
  row: Record<string, unknown>,
  network: SolanaNetwork,
): SellerRequest {
  const read = (field: BuyerInitField) =>
    validateBuyerInitField(field, row[field]);
  const variant = read(BUYER_INIT_FIELDS.VARIANT);
  const quantization = read(BUYER_INIT_FIELDS.QUANTIZATION);
  const maxAtomic = atomic(read(BUYER_INIT_FIELDS.MAX_USDC));
  // The free answer bound; a paid seller is asked for at most what it quoted, so a spending ceiling does
  // not shorten free answers.
  const maxTokens = Number(read(BUYER_INIT_FIELDS.MAX_TOKENS));
  return {
    selection: {
      modelId: read(BUYER_INIT_FIELDS.MODEL_ID),
      variant: variant || null,
      quantization: quantization || null,
    },
    reasoning: REASONING_LEVELS.OFF,
    lowestReasoning: null,
    network: solanaChain(network).caip2,
    asset: solanaChain(network).usdc,
    maxTokens,
    maxAtomic,
    priceCeilings: {
      inputAtomicPerMtok: atomic(read(BUYER_INIT_FIELDS.INPUT_PRICE)),
      outputAtomicPerMtok: atomic(read(BUYER_INIT_FIELDS.OUTPUT_PRICE)),
    },
    minimumBadge: SELLER_BADGES.DECLARED_USAGE,
    retention: [DATA_RETENTION.NONE],
  };
}
export function buildBuyerInit(
  input: unknown,
  network: SolanaNetwork = SOLANA_NETWORKS.DEVNET,
): BuyerInitPlan {
  try {
    const row = controlObject(input, Object.values(BUYER_INIT_FIELDS));
    const policy = request(row, network);
    const checked = selectSellers({
      request: policy,
      sellers: [],
      stats: new Map(),
      now: 0,
      random: () => 0,
    });
    if (!checked.ok && checked.code === SELLER_SELECTION_CODES.INVALID)
      throw new BuyerInitError(BUYER_INIT_CODES.INVALID);
    const read = (field: BuyerInitField) =>
      validateBuyerInitField(field, row[field]);
    const nodeId = read(BUYER_INIT_FIELDS.SELLER_NODE_ID);
    const owner = read(BUYER_INIT_FIELDS.SELLER_OWNER);
    if (!nodeId !== !owner)
      throw new BuyerInitError(
        BUYER_INIT_CODES.INVALID,
        nodeId
          ? BUYER_INIT_FIELDS.SELLER_OWNER
          : BUYER_INIT_FIELDS.SELLER_NODE_ID,
      );
    const relayUrl = read(BUYER_INIT_FIELDS.RELAY_URL);
    const baseUrl = read(BUYER_INIT_FIELDS.DISCOVERY_URL);
    return {
      request: policy,
      session: {
        ...BUYER_SESSION_DEFAULT_POLICY,
        whenExhausted: CHANNEL_WHEN_EXHAUSTED.CONTINUE,
      },
      sellers: nodeId
        ? [{ owner, nodeId, relayUrl, directAddresses: [], manualTrust: false }]
        : [],
      discovery: nodeId
        ? { baseUrl }
        : {
            baseUrl,
            open: true,
            ...(policy.maxAtomic !== '0' &&
              (policy.priceCeilings.inputAtomicPerMtok !== '0' ||
                policy.priceCeilings.outputAtomicPerMtok !== '0') && {
                paidAuto: true as const,
              }),
          },
      identity: { rpcUrl: read(BUYER_INIT_FIELDS.RPC_URL) },
    };
  } catch (error) {
    if (error instanceof BuyerInitError) throw error;
    throw new BuyerInitError(BUYER_INIT_CODES.INVALID);
  }
}

export function buyerInitFields(
  mode: BuyerInitMode = BUYER_INIT_MODES.SHORT,
): readonly BuyerInitField[] {
  switch (mode) {
    case BUYER_INIT_MODES.SHORT:
      return [BUYER_INIT_FIELDS.SELLER_NODE_ID, BUYER_INIT_FIELDS.SELLER_OWNER];
    case BUYER_INIT_MODES.ADVANCED:
      return Object.values(BUYER_INIT_FIELDS);
    default:
      throw new BuyerInitError(BUYER_INIT_CODES.INVALID);
  }
}
export function buyerInitModelNeedsConfirmation(value: unknown): boolean {
  const model = validateBuyerInitField(BUYER_INIT_FIELDS.MODEL_ID, value);
  // Advisory only: custom identifiers remain valid and are never rewritten.
  return /^[^\p{L}\p{N}]/u.test(model) || /\s/u.test(model);
}
