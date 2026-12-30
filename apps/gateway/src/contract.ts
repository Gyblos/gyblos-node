import { BUYER_ACCOUNT_ID } from '@gyblos/protocol/buyer-auth';
import {
  REASONING_LEVELS,
  type ReasoningLevel,
} from '@gyblos/protocol/constants';
import type { PublicPricesV2 } from '@gyblos/protocol/control-types';
import type { SellerPolicy } from '@gyblos/protocol/seller-policy';

import {
  ERRORS,
  LIMITS,
  PROVIDER_URLS,
  PROVIDERS,
  SHARED_PREFIX,
  type External,
  type Provider,
} from './constants';

export { MANAGED_POLICY } from './constants';

export function reviewedRates(model: {
  inputMicrosPerMillion?: number;
  cachedInputMicrosPerMillion?: number;
  outputMicrosPerMillion?: number;
}) {
  return JSON.stringify([
    model.inputMicrosPerMillion,
    model.cachedInputMicrosPerMillion ?? null,
    model.outputMicrosPerMillion,
  ]);
}

export function record(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}
export function invalid(): never {
  throw new Error(ERRORS.BAD);
}
export function isExternal(value: unknown): value is External {
  return typeof value === 'string' && Object.hasOwn(PROVIDER_URLS, value);
}
export interface Account {
  login: string;
  id: string;
  secret: string;
}
export function sharedBuyer(id: string): boolean {
  return (
    id.startsWith(SHARED_PREFIX) &&
    /^[a-z0-9]{1,24}$/.test(id.slice(SHARED_PREFIX.length))
  );
}
export type Member =
  Invitation | { login: string; id: string; shared: true; name: string };
export type Invitation =
  Account | { login: string; id: string; managedOnly: true };
export function parseAccounts(json: string): Account[] {
  return parseInvitations(json).filter(
    (value): value is Account => 'secret' in value,
  );
}
export function parseInvitations(json: string): Invitation[] {
  const list: unknown = JSON.parse(json);
  if (!Array.isArray(list)) return invalid();
  const seen = new Set<string>();
  return list.map((row: unknown): Invitation => {
    if (
      !record(row) ||
      typeof row.login !== 'string' ||
      !/^[a-z0-9][a-z0-9-]{0,38}$/i.test(row.login) ||
      typeof row.id !== 'string' ||
      !BUYER_ACCOUNT_ID.test(row.id)
    )
      return invalid();
    const login = row.login.toLowerCase();
    const { id, secret } = row;
    for (const field of ['login/' + login, 'id/' + id]) {
      if (seen.has(field)) return invalid();
      seen.add(field);
    }
    if (row.managedOnly === true && secret === undefined)
      return { login, id, managedOnly: true };
    if (
      row.managedOnly !== undefined ||
      typeof secret !== 'string' ||
      secret.length < LIMITS.secret ||
      seen.has('secret/' + secret)
    )
      return invalid();
    seen.add('secret/' + secret);
    return { login, id, secret };
  });
}
export interface FreeNode {
  id: string;
  node: string;
  variant: string | null;
  quantization: string | null;
}
function variant(value: unknown): value is string | null {
  return (
    value === null ||
    (typeof value === 'string' && /^[a-zA-Z0-9._:+-]{1,128}$/.test(value))
  );
}
export function parseFreeNodes(text: string): FreeNode[] {
  const array: unknown = JSON.parse(text);
  if (!Array.isArray(array)) return invalid();
  const seen = new Set<string>();
  return array.map((item: unknown) => {
    if (
      !record(item) ||
      typeof item.id !== 'string' ||
      selectModel(item.id).provider !== PROVIDERS.GYBLOS ||
      typeof item.node !== 'string' ||
      !/^[0-9a-f]{64}$/.test(item.node) ||
      !variant(item.quantization) ||
      !variant(item.variant) ||
      seen.has(item.id)
    )
      return invalid();
    seen.add(item.id);
    return {
      id: item.id,
      node: item.node,
      variant: item.variant,
      quantization: item.quantization,
    };
  });
}
export interface Listing {
  nodeId: string;
  policy?: SellerPolicy;
  models: readonly {
    modelId: string;
    variant: string | null;
    quantization: string | null;
    pricing: Pick<PublicPricesV2, 'inputAtomicPerMtok' | 'outputAtomicPerMtok'>;
    reasoning: readonly ReasoningLevel[];
  }[];
}
export function allowedModels(nodes: FreeNode[], rows: Listing[]) {
  return nodes
    .filter((target) =>
      rows.some(
        (listing) =>
          listing.nodeId === target.node &&
          listing.models.some(
            (entry) =>
              entry.modelId === target.id &&
              entry.quantization === target.quantization &&
              entry.variant === target.variant &&
              entry.pricing.inputAtomicPerMtok === '0' &&
              entry.pricing.outputAtomicPerMtok === '0' &&
              entry.reasoning.includes(REASONING_LEVELS.OFF),
          ),
      ),
    )
    .map((entry) => entry.id);
}

export function selectModel(id: string): { provider: Provider; model: string } {
  if (
    !id ||
    id.length > LIMITS.modelLen ||
    id.includes('..') ||
    !/^[a-zA-Z0-9][a-zA-Z0-9._+:@-]*(\/[a-zA-Z0-9][a-zA-Z0-9._+:@-]*)*$/.test(
      id,
    )
  )
    return invalid();
  if (!id.includes('/')) return { provider: PROVIDERS.GYBLOS, model: id };
  const provider = id.split('/')[0];
  if (
    provider === PROVIDERS.MANAGED &&
    id.indexOf('/', provider.length + 1) < 0
  )
    return { provider, model: id.slice(provider.length + 1) };
  if (!isExternal(provider)) return invalid();
  return { provider, model: id.slice(provider.length + 1) };
}
const CHAT_FIELDS = [
  'model',
  'messages',
  'stream',
  'stream_options',
  'temperature',
  'max_tokens',
  'max_completion_tokens',
  'tools',
  'tool_choice',
  'parallel_tool_calls',
  'top_p',
  'stop',
  'response_format',
  'seed',
  'frequency_penalty',
  'presence_penalty',
  'reasoning_effort',
];
export interface Chat extends Record<string, unknown> {
  model: string;
  messages: unknown[];
  stream?: boolean;
}
export function safeChat(value: unknown): Chat {
  if (
    !record(value) ||
    typeof value.model !== 'string' ||
    Object.keys(value).some((field) => !CHAT_FIELDS.includes(field)) ||
    !Array.isArray(value.messages) ||
    !value.messages.length ||
    !value.messages.every(
      (entry: unknown) => record(entry) && typeof entry.role === 'string',
    ) ||
    (value.stream !== undefined && typeof value.stream !== 'boolean')
  )
    return invalid();
  selectModel(value.model);
  if (
    value.stream_options !== undefined &&
    (!record(value.stream_options) ||
      Object.keys(value.stream_options).some(
        (field) => field !== 'include_usage',
      ) ||
      typeof value.stream_options.include_usage !== 'boolean')
  )
    return invalid();
  if (
    value.max_tokens === null ||
    value.max_completion_tokens === null ||
    (value.max_tokens !== undefined &&
      value.max_completion_tokens !== undefined)
  )
    return invalid();
  const n =
    value.max_tokens ?? value.max_completion_tokens ?? LIMITS.defaultTokens;
  if (
    typeof n !== 'number' ||
    !Number.isSafeInteger(n) ||
    n <= 0 ||
    n > LIMITS.tokens
  )
    return invalid();
  return {
    ...value,
    model: value.model,
    messages: value.messages,
    ...(value.max_completion_tokens !== undefined ? {} : { max_tokens: n }),
  };
}
export function parseJson(text: string): unknown {
  try {
    const result: unknown = JSON.parse(text);
    return result;
  } catch {
    return undefined;
  }
}
export async function limitedText(input: Request | Response, max: number) {
  const reader = input.body?.getReader();
  if (!reader) return '';
  let remaining = max;
  let out = '';
  const decoder = new TextDecoder('utf-8', { fatal: true });
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) return out + decoder.decode();
      remaining -= value.byteLength;
      if (remaining < 0) throw Error(ERRORS.TOO_LARGE);
      out += decoder.decode(value, { stream: true });
    }
  } catch (error) {
    await reader.cancel().catch(() => {});
    throw error;
  } finally {
    reader.releaseLock();
  }
}
