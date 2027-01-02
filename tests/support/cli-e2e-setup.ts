import { readFile } from 'node:fs/promises';

import {
  ROLE_FILES,
  rolePathIn,
  type HomeEnvironment,
} from '@gyblos/config/home';
import { type SolanaNetwork } from '@gyblos/config/network';
import { parseRoleConfig } from '@gyblos/node/roles';
import { MODEL_IDS, type P2PRole } from '@gyblos/protocol/constants';

import { FAKE_OPENAI_MODEL, type startFakeOpenAi } from './fake-openai';

export const CLI_E2E_MODEL = MODEL_IDS.LLAMA_3_3_70B;

export async function cliE2eRole(environment: HomeEnvironment, role: P2PRole) {
  return parseRoleConfig(
    JSON.parse(
      await readFile(
        rolePathIn(environment, role, ROLE_FILES.roleConfig),
        'utf8',
      ),
    ),
  );
}

export const CLI_E2E_OFFERS = {
  PAID: 'paid',
  FREE: 'free',
} as const;
export type CliE2eOffer = (typeof CLI_E2E_OFFERS)[keyof typeof CLI_E2E_OFFERS];

export const CLI_E2E_PRICES = {
  LOW: { input: '1', output: '2' },
  MID: { input: '4', output: '8' },
  HIGH: { input: '100', output: '200' },
} as const;
export interface CliE2ePrice {
  readonly input: string;
  readonly output: string;
}
export const CLI_E2E_CONTEXT_TOKENS = 32768;
export type CliE2eEngine = Awaited<ReturnType<typeof startFakeOpenAi>>;
export interface CliE2eSellerOptions {
  readonly thinking?: 'enable_thinking' | 'chat_template';
  readonly model?: string;
  readonly upstreamModel?: string;
  readonly slots?: number;
  readonly sessionWindow?: number;
  readonly beforeStart?: readonly string[];
  readonly engine?: CliE2eEngine;
  readonly freeTokens?: { readonly daily: number; readonly buyer: number };
  readonly prepare?: (environment: HomeEnvironment) => Promise<void>;
  readonly config?: (indexUrl: string, engineUrl: string) => string;
}

export interface CliE2eBuyerOptions {
  readonly desktopChosenPrices?: boolean;
  readonly usdcAtomic?: bigint;
  readonly answers?: readonly string[];
}

export function cliE2eSellerConfig(
  network: SolanaNetwork,
  indexUrl: string,
  engineUrl: string,
  offer: CliE2eOffer,
  price: CliE2ePrice,
  options: CliE2eSellerOptions = {},
) {
  if (options.config) return options.config(indexUrl, engineUrl);
  const { daily, buyer } = options.freeTokens ?? {
    daily: 10_000,
    buyer: 1_000,
  };
  return [
    'version = 1',
    '[node]',
    `network = "${network}"`,
    ...(options.slots || options.sessionWindow ? ['[limits]'] : []),
    ...(options.slots ? ['max_concurrent_requests = ' + options.slots] : []),
    ...(options.sessionWindow
      ? ['session_window = ' + options.sessionWindow]
      : []),
    '[discovery]',
    'publish = true',
    `url = "${indexUrl}"`,
    '[[offers]]',
    `model = "${options.model ?? CLI_E2E_MODEL}"`,
    'reasoning = ["off"]',
    `engine = { kind = "openai", url = "${engineUrl}", upstream_model = "${options.upstreamModel ?? FAKE_OPENAI_MODEL}", context_tokens = ${CLI_E2E_CONTEXT_TOKENS}${options.thinking ? `, thinking = "${options.thinking}"` : ''} }`,
    offer === CLI_E2E_OFFERS.FREE
      ? `free = { daily_token_cap = ${daily}, per_buyer_cap = ${buyer} }`
      : `price = { input_per_mtok = "${price.input}", output_per_mtok = "${price.output}", currency = "USDC" }`,
    '',
  ].join('\n');
}

export function cliE2eBuyerInitAnswers(
  seller: { nodeId: string; owner: string },
  indexUrl: string,
  registryUrl: string,
) {
  return [
    seller.nodeId,
    seller.owner,
    CLI_E2E_MODEL,
    '',
    '-',
    '64',
    '0.5',
    '5',
    '10',
    indexUrl,
    '',
    registryUrl,
    'y',
  ];
}
