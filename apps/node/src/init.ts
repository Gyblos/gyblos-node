import type { SolanaNetwork } from '@gyblos/config/network';
import { SELLER_TRANSPORT_MODES } from '@gyblos/node/constants';
import {
  MODEL_CLASSIFICATIONS,
  type EngineKind,
} from '@gyblos/protocol/constants';
import { resolveModel } from '@gyblos/protocol/models';

import { SELLER_DOCS } from './constants';

export interface TransportFlags {
  transport?: string;
  httpsOrigin?: string;
  httpsBind?: string;
}

export interface InitAnswers extends TransportFlags {
  engine: EngineKind;
  url: string;
  model: string;
  // Remote engines only; the parser requires context_tokens for them and refuses it for Ollama.
  upstreamModel?: string;
  contextTokens?: number;
  thinking?: string;
  maxConcurrentRequests?: number;
  apiKeyEnv?: string;
  dailyTokenCap: number;
  perBuyerCap: number;
  publish: boolean;
}

const quote = (value: string) => JSON.stringify(value);

function engineTable(answers: InitAnswers) {
  const fields = [
    `kind = ${quote(answers.engine)}`,
    `url = ${quote(answers.url)}`,
  ];
  if (answers.apiKeyEnv)
    fields.push(`api_key_env = ${quote(answers.apiKeyEnv)}`);
  if (answers.upstreamModel)
    fields.push(`upstream_model = ${quote(answers.upstreamModel)}`);
  if (answers.contextTokens !== undefined)
    fields.push(`context_tokens = ${answers.contextTokens}`);
  if (answers.thinking !== undefined)
    fields.push(`thinking = ${quote(answers.thinking)}`);
  return `{ ${fields.join(', ')} }`;
}

// An identifier the catalog cannot even read is left for the parser to refuse.
function isCustom(model: string) {
  try {
    return resolveModel(model).kind === MODEL_CLASSIFICATIONS.CUSTOM;
  } catch {
    return false;
  }
}

// The name `ollama pull` knows: a catalog id is pulled by its first Ollama alias.
export function ollamaTag(model: string) {
  try {
    const resolved = resolveModel(model);
    if (
      resolved.kind === MODEL_CLASSIFICATIONS.CATALOG &&
      resolved.model.id === model
    )
      return resolved.model.aliases[0] ?? model;
  } catch {
    // Left as typed; the parser refuses it before anything is printed.
  }
  return model;
}

function transportTable({ transport, httpsOrigin, httpsBind }: TransportFlags) {
  if (
    (transport === undefined || transport === SELLER_TRANSPORT_MODES.IROH) &&
    httpsOrigin === undefined &&
    httpsBind === undefined
  )
    return [];
  const lines = ['[transport]'];
  if (transport !== undefined) lines.push(`mode = ${quote(transport)}`);
  if (httpsOrigin !== undefined)
    lines.push(`https_origin = ${quote(httpsOrigin)}`);
  if (httpsBind !== undefined) lines.push(`https_bind = ${quote(httpsBind)}`);
  return [...lines, ''];
}

export function initToml(answers: InitAnswers, network: SolanaNetwork) {
  const custom = isCustom(answers.model);
  return [
    `# Written by \`gyblos seller init\`. Check it with \`gyblos doctor\`; ${SELLER_DOCS.CONFIGURATION} lists every key.`,
    '',
    'version = 1',
    '',
    '[node]',
    `network = ${quote(network)}`,
    '',
    ...transportTable(answers),
    ...(answers.maxConcurrentRequests === undefined
      ? []
      : [
          '[limits]',
          `max_concurrent_requests = ${answers.maxConcurrentRequests}`,
          '',
        ]),
    '[discovery]',
    `publish = ${answers.publish}`,
    '',
    '[[offers]]',
    `model = ${quote(answers.model)}`,
    ...(custom ? ['custom = true'] : []),
    `engine = ${engineTable(answers)}`,
    `free = { daily_token_cap = ${answers.dailyTokenCap}, per_buyer_cap = ${answers.perBuyerCap} }`,
    '',
  ].join('\n');
}
