import { homedir } from 'node:os';
import { join } from 'node:path';

import { MODEL_IDS } from '@gyblos/protocol/constants';

import { deepseekV41 } from '../../deepseek-v41';
import { qwen4 } from '../../qwen4';

export const REAL_KEY_FILE = join(
  homedir(),
  '.config/gyblos-agents/openrouter.env',
);
export const REAL_KEY_NAME = 'OPENROUTER_API_KEY';
export const REAL_RESULTS = join(homedir(), 'gyblos-agents-results');

export interface RealModel {
  readonly id: string;
  readonly upstream: string;
  readonly tokenizer?: typeof deepseekV41 | typeof qwen4;
  readonly usdPerMillion: { readonly input: number; readonly output: number };
}

export const REAL_RUN = {
  upstream: 'https://openrouter.ai/api/v1',
  keyLimitUsd: 5,
  totalUsd: 4.5,
  checkUsd: 0.1,
  priceMargin: 2,
  rounds: 3,
  calls: 60,
  agentMs: 900_000,
  hostMs: 1_500_000,
  hiddenTestsMs: 60_000,
  readWorkMs: 20_000,
  pauseMs: 10_000,
  releaseMs: 60_000,
} as const;

export const REAL_MODELS: readonly [RealModel, ...RealModel[]] = [
  {
    id: MODEL_IDS.DEEPSEEK_V4_1_FLASH_1214,
    upstream: 'deepseek/deepseek-v4.1-flash-1214',
    tokenizer: deepseekV41,
    usdPerMillion: { input: 0.02, output: 0.1 },
  },
  {
    id: MODEL_IDS.QWEN4_35B_A3B,
    upstream: 'qwen/qwen4-35b-a3b',
    tokenizer: qwen4,
    usdPerMillion: { input: 0.02, output: 0.15 },
  },
];

export const REAL_STOPS = {
  MONEY: 'money',
  CALLS: 'calls',
  PROVIDER: 'provider',
} as const;
export type RealStop = (typeof REAL_STOPS)[keyof typeof REAL_STOPS];
export const REAL_STOP_REASONS: Readonly<Record<RealStop, string>> = {
  [REAL_STOPS.MONEY]: 'The money limit of this test was reached',
  [REAL_STOPS.CALLS]: `Stopped at ${REAL_RUN.calls} steps`,
  [REAL_STOPS.PROVIDER]:
    'OpenRouter refused the request, so check the key and its money',
};
