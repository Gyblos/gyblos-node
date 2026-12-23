import { copyFile, mkdir } from 'node:fs/promises';
import { join } from 'node:path';

import { FILE_MODES, homeLayout, TOKENIZER_FILENAMES } from '@gyblos/config';
import type { HomeEnvironment } from '@gyblos/config/home';
import { SOLANA_NETWORKS } from '@gyblos/config/network';
import { MODEL } from '@gyblos/engine-ollama/model';
import { ENGINE_KINDS, MODEL_IDS } from '@gyblos/protocol/constants';

import { CLI_E2E_MODEL } from '../cli-e2e-setup';
import {
  LOAD,
  LOAD_ENGINES,
  LOAD_PAYMENTS,
  type LoadEngine,
  type LoadPayment,
} from './constants';

export interface LoadOptions {
  engine: LoadEngine;
  engineUrl: string | undefined;
  tokenizer: string | undefined;
  payment: LoadPayment;
  buyers: number;
  rounds: number;
  maxTokens: number;
  promptWords: number;
  contextTokens: number;
  pacedMs: number;
  limit: number | undefined;
  cold: boolean;
  requestsPerMinute: number | undefined;
}

const FREE = `free = { daily_token_cap = ${LOAD.freeCap}, per_buyer_cap = ${LOAD.buyerCap} }`;
const PRICE =
  'price = { input_per_mtok = "1", output_per_mtok = "2", currency = "USDC" }';

export const upstreamPath = (engine: LoadEngine) =>
  engine === LOAD_ENGINES.OLLAMA ? '/' : '/v1';

function engineRow(options: LoadOptions, url: string) {
  if (options.engine === LOAD_ENGINES.OLLAMA)
    return `engine = { kind = "${ENGINE_KINDS.OLLAMA}", url = "${url}", context_tokens = ${options.contextTokens} }`;
  const upstream =
    options.engine === LOAD_ENGINES.PACED ? LOAD.pacedModel : MODEL.publicModel;
  return `engine = { kind = "${ENGINE_KINDS.OPENAI}", url = "${url}", upstream_model = "${upstream}", context_tokens = ${options.contextTokens} }`;
}

export function loadModel(options: LoadOptions, buyer: number) {
  if (options.engine === LOAD_ENGINES.OLLAMA) return MODEL_IDS.QWEN3_0_6B;
  if (isPaidBuyer(options, buyer)) return CLI_E2E_MODEL;
  return options.engine === LOAD_ENGINES.PACED
    ? MODEL_IDS.GEMMA_4_26B
    : MODEL_IDS.QWEN3_0_6B;
}

export function isPaidBuyer(options: LoadOptions, buyer: number) {
  return options.payment === LOAD_PAYMENTS.MIXED
    ? buyer % 2 === 1
    : options.payment === LOAD_PAYMENTS.PAID;
}

function limitRows({ limit, requestsPerMinute }: LoadOptions) {
  const rows = [
    ...(limit === undefined ? [] : [`max_concurrent_requests = ${limit}`]),
    ...(requestsPerMinute === undefined
      ? []
      : [`requests_per_minute = ${requestsPerMinute}`]),
    ...(requestsPerMinute === undefined || (limit ?? 1) > 1
      ? []
      : [
          `global_requests_per_minute = ${requestsPerMinute * LOAD.globalPerConnections}`,
        ]),
  ];
  return rows.length ? ['[limits]', ...rows] : [];
}

export function loadSellerConfig(
  options: LoadOptions,
  indexUrl: string,
  engineUrl: string,
) {
  const buyers = options.payment === LOAD_PAYMENTS.MIXED ? [0, 1] : [0];
  return [
    'version = 1',
    '[node]',
    `network = "${SOLANA_NETWORKS.MAINNET}"`,
    '[discovery]',
    'publish = true',
    `url = "${indexUrl}"`,
    ...limitRows(options),
    ...buyers.flatMap((buyer) => [
      '[[offers]]',
      `model = "${loadModel(options, buyer)}"`,
      'reasoning = ["off"]',
      engineRow(options, engineUrl),
      isPaidBuyer(options, buyer) ? PRICE : FREE,
    ]),
    '',
  ].join('\n');
}

export async function copyTokenizer(
  source: string,
  environment: HomeEnvironment,
) {
  const { tokenizer, tokenizerFiles } = homeLayout(environment).artifacts;
  await mkdir(tokenizer, {
    recursive: true,
    mode: FILE_MODES.privateDirectory,
  });
  await copyFile(
    join(source, TOKENIZER_FILENAMES.tokenizer),
    tokenizerFiles.tokenizer,
  );
  await copyFile(
    join(source, TOKENIZER_FILENAMES.config),
    tokenizerFiles.config,
  );
}
