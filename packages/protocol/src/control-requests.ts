// Parses detached control requests and hashes all terms; transport supplies authenticated peer identity.
import { SESSION_BLOCKS } from './batch/blocks';
import { BUYER_AUTH_LIMITS } from './buyer-auth-constants';
import {
  CACHE_USAGE_OPTION,
  CONTROL_ACCESS_VERSION,
  CONTROL_CODES,
  CONTROL_DOMAINS,
  CONTROL_LIMITS,
  CONTROL_METHODS,
  CONTROL_VERSION,
  PROMO_CODE,
  PUBLIC_RECORD_LIMITS,
  REQUEST_OPTION_LIMITS,
} from './constants';
import type {
  ControlOfferParams,
  ControlQuery,
  ModelSelection,
  OfferQuery,
} from './control-types';
import {
  controlAddress,
  controlAtomic,
  controlFail,
  controlHex,
  controlIdentifier,
  controlInteger,
  controlNetwork,
  controlObject,
  controlProfile,
  controlReasoning,
  controlText,
} from './control-validation';
import { parseQuotedPrices } from './pricing-v2';
import { bytesHex } from './public-validation';
import { parseOptionNames } from './request-options';
import { signingBytes } from './signing';

function automaticOptions(
  { options, tools, maxAtomic }: ControlOfferParams,
  allowWindow: boolean,
) {
  if (options?.length === 0) return {};
  const asked = [...(options ?? [])];
  const add = (name: string) => {
    if (asked.length < REQUEST_OPTION_LIMITS.names && !asked.includes(name))
      asked.push(name);
  };
  add(CACHE_USAGE_OPTION);
  if (allowWindow && !tools && maxAtomic !== '0')
    add(SESSION_BLOCKS.windowOption);
  return { options: asked };
}

export function buildOfferQuery(
  requestId: string,
  terms: Omit<ControlOfferParams, 'promoCode'>,
  promoCode: string | undefined,
  cache: boolean,
  allowWindow = true,
): OfferQuery {
  return parseOfferQuery({
    version: CONTROL_VERSION,
    method: CONTROL_METHODS.OFFER,
    requestId,
    params: {
      ...terms,
      ...(cache && automaticOptions(terms, allowWindow)),
      ...(promoCode === undefined ? {} : { promoCode }),
    },
  });
}

export function parseModelSelection(value: unknown): ModelSelection {
  const input = controlObject(value, ['modelId', 'variant', 'quantization']);
  return {
    modelId: controlIdentifier(input.modelId),
    variant: input.variant === null ? null : controlIdentifier(input.variant),
    quantization:
      input.quantization === null
        ? null
        : controlIdentifier(input.quantization),
  };
}
export function parseControlQuery(value: unknown): ControlQuery {
  const input = controlObject(value, [
    'version',
    'requestId',
    'method',
    'params',
  ]);
  if (input.version !== CONTROL_VERSION)
    return controlFail(CONTROL_CODES.VERSION);
  const requestId = controlHex(input.requestId, CONTROL_LIMITS.requestIdBytes);
  if (
    input.method === CONTROL_METHODS.CATALOG ||
    input.method === CONTROL_METHODS.PRESENCE
  ) {
    controlObject(input.params, []);
    return {
      version: CONTROL_VERSION,
      requestId,
      method: input.method,
      params: {},
    };
  }
  if (input.method !== CONTROL_METHODS.OFFER) return controlFail();
  return {
    version: CONTROL_VERSION,
    requestId,
    method: CONTROL_METHODS.OFFER,
    params: parseOfferParams(input.params),
  };
}
function parseOfferParams(value: unknown): ControlOfferParams {
  const present = (key: string) =>
    !!value && typeof value === 'object' && Object.hasOwn(value, key);
  const profiled = present('profile');
  const tools = present('tools');
  const sized = present('inputTokens');
  const promo = present('promoCode');
  const long = present('longAnswer');
  const longInput = present('longInput');
  const optional = present('options');
  const params = controlObject(value, [
    ...(profiled ? ['profile'] : []),
    ...(tools ? ['tools'] : []),
    ...(sized ? ['inputTokens'] : []),
    ...(promo ? ['promoCode'] : []),
    ...(long ? ['longAnswer'] : []),
    ...(longInput ? ['longInput'] : []),
    ...(optional ? ['options'] : []),
    'buyer',
    'buyerNodeId',
    'selection',
    'reasoning',
    'maxTokens',
    'maxAtomic',
    'priceCeilings',
    'network',
    'asset',
    'catalogDigest',
  ]);
  const options = optional ? parseOptionNames(params.options) : undefined;
  return {
    ...(profiled ? { profile: controlProfile(params.profile) } : {}),
    buyer: controlAddress(params.buyer),
    buyerNodeId: controlHex(params.buyerNodeId),
    selection: parseModelSelection(params.selection),
    reasoning: controlReasoning(params.reasoning),
    maxTokens: controlInteger(
      params.maxTokens,
      1,
      PUBLIC_RECORD_LIMITS.maxContextTokens,
    ),
    maxAtomic: controlAtomic(params.maxAtomic),
    priceCeilings: parseQuotedPrices(params.priceCeilings, options),
    network: controlNetwork(params.network),
    asset: controlAddress(params.asset),
    catalogDigest: controlHex(params.catalogDigest),
    ...(tools ? { tools: params.tools === true ? true : controlFail() } : {}),
    ...(sized
      ? {
          inputTokens: controlInteger(
            params.inputTokens,
            1,
            PUBLIC_RECORD_LIMITS.maxContextTokens,
          ),
        }
      : {}),
    ...(long
      ? { longAnswer: params.longAnswer === true ? true : controlFail() }
      : {}),
    ...(longInput
      ? { longInput: params.longInput === true ? true : controlFail() }
      : {}),
    ...(options && { options }),
    ...(promo
      ? {
          promoCode: controlText(
            params.promoCode,
            PROMO_CODE.maxTokenCharacters,
          ),
        }
      : {}),
  };
}
export function parseOfferQuery(
  value: unknown,
  remoteNodeId?: string,
): OfferQuery {
  const query = parseControlQuery(value);
  if (query.method !== CONTROL_METHODS.OFFER) return controlFail();
  if (
    remoteNodeId !== undefined &&
    query.params.buyerNodeId !== controlHex(remoteNodeId)
  )
    return controlFail(CONTROL_CODES.POLICY);
  return query;
}
export function parseControlExchange(
  value: unknown,
  peer: string,
): {
  query: ControlQuery;
  accessToken?: string;
} {
  if (
    !value ||
    typeof value !== 'object' ||
    Object.getOwnPropertyDescriptor(value, 'version')?.value !==
      CONTROL_ACCESS_VERSION
  )
    return { query: parseControlQuery(value) };
  const frame = controlObject(value, [
    'version',
    'requestId',
    'query',
    'accessToken',
  ]);
  const query = parseOfferQuery(frame.query, peer);
  if (frame.requestId !== query.requestId) return controlFail();
  return {
    query,
    accessToken: controlText(
      frame.accessToken,
      BUYER_AUTH_LIMITS.maxAccessChars,
    ),
  };
}
export async function controlRequestDigest(value: unknown): Promise<string> {
  const query = parseControlQuery(value);
  return bytesHex(
    new Uint8Array(
      await crypto.subtle.digest(
        'SHA-256',
        signingBytes(CONTROL_DOMAINS.REQUEST, query),
      ),
    ),
  );
}
