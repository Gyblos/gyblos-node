import { PREVIEW_FUNDING } from './constants';

export const JOURNEY = { TOPUP: 'topup', PICK: 'pick', CHAT: 'chat' } as const;
export type Journey = (typeof JOURNEY)[keyof typeof JOURNEY];

export const JOURNEY_STEP = {
  PREPARING: 'preparing',
  ANSWER: 'answer',
  BALANCE: 'balance',
  RAISED: 'raised',
  EMPTY: 'empty',
} as const;
export type JourneyStep = (typeof JOURNEY_STEP)[keyof typeof JOURNEY_STEP];

export type JourneyPrice = { readonly input: number; readonly output: number };
export const JOURNEY_PRICE = {
  LISTED: { input: 140_000, output: 280_000 },
  RAISED: { input: 200_000, output: 400_000 },
} as const satisfies Record<string, JourneyPrice>;

export const JOURNEY_TYPICAL_ANSWER = {
  INPUT_TOKENS: 1_000,
  OUTPUT_TOKENS: 500,
} as const;
export const JOURNEY_BALANCE_ATOMIC = {
  READY: 2_000_000,
  LOW: 1_970_000,
  EMPTY: 0,
} as const;
export const JOURNEY_TOPUP_ATOMIC = {
  SMALL: 2_000_000,
  MEDIUM: 5_000_000,
  LARGE: 10_000_000,
} as const;

const ATOMIC_PER_MTOK = 1_000_000;
const ESTIMATE = { BASE: 10, DIGITS: 2 } as const;
const USDC_DETAIL = { DECIMALS: 4 } as const;

export type JourneyRoute = {
  journey: Journey;
  step: JourneyStep | null;
  emptyBalance: boolean;
};

export type JourneyModel = {
  id: string;
  name: string;
  publisher: string;
  modelId: string;
  price: JourneyPrice | null;
  seller: string;
};
const LLAMA_FREE: JourneyModel = {
  id: 'llama-3-2-1b',
  name: 'Llama 3.2 1B',
  publisher: 'Meta',
  modelId: 'meta/llama-3.2-1b',
  price: null,
  seller: 'Community node',
};
export const JOURNEY_PAID_MODEL: JourneyModel = {
  id: 'deepseek-v4-1-flash',
  name: 'DeepSeek V4.1 Flash',
  publisher: 'DeepSeek',
  modelId: 'deepseek/deepseek-v4.1-flash',
  price: JOURNEY_PRICE.LISTED,
  seller: 'Seller 4b91…1f32',
};
export const JOURNEY_MODELS: readonly JourneyModel[] = [
  LLAMA_FREE,
  JOURNEY_PAID_MODEL,
  {
    id: 'qwen3-coder-30b-a3b',
    name: 'Qwen3 Coder 30B-A3B',
    publisher: 'Qwen',
    modelId: 'qwen/qwen3-coder-30b-a3b',
    price: { input: 110_000, output: 330_000 },
    seller: 'Seller 7c02…9a1d',
  },
  {
    id: 'gpt-oss-120b',
    name: 'gpt-oss 120B',
    publisher: 'OpenAI',
    modelId: 'openai/gpt-oss-120b',
    price: { input: 250_000, output: 750_000 },
    seller: 'Seller e13a…44b0',
  },
];

export function journeyBalanceAtomic(route: JourneyRoute): number {
  if (route.emptyBalance) return JOURNEY_BALANCE_ATOMIC.EMPTY;
  return route.step === JOURNEY_STEP.BALANCE
    ? JOURNEY_BALANCE_ATOMIC.LOW
    : JOURNEY_BALANCE_ATOMIC.READY;
}

export function answerCostAtomic(price: JourneyPrice): number {
  const tokens =
    JOURNEY_TYPICAL_ANSWER.INPUT_TOKENS * price.input +
    JOURNEY_TYPICAL_ANSWER.OUTPUT_TOKENS * price.output;
  return Math.round(tokens / ATOMIC_PER_MTOK);
}

export function approximateAnswers(
  balanceAtomic: number,
  price: JourneyPrice,
): number {
  const count = Math.floor(balanceAtomic / answerCostAtomic(price));
  const unit =
    ESTIMATE.BASE ** Math.max(0, String(count).length - ESTIMATE.DIGITS);
  return Math.round(count / unit) * unit;
}

export function journeyUsdcDetail(atomic: number): string {
  return (
    (atomic / PREVIEW_FUNDING.ATOMIC_PER_USDC).toFixed(USDC_DETAIL.DECIMALS) +
    ' USDC'
  );
}
export function formatApproximateAnswers(count: number): string {
  return 'about ' + count.toLocaleString('en-US') + ' answers';
}

function isJourney(value: string | null): value is Journey {
  return (
    value === JOURNEY.TOPUP || value === JOURNEY.PICK || value === JOURNEY.CHAT
  );
}

function isStep(value: string): value is JourneyStep {
  return (
    value === JOURNEY_STEP.PREPARING ||
    value === JOURNEY_STEP.ANSWER ||
    value === JOURNEY_STEP.BALANCE ||
    value === JOURNEY_STEP.RAISED ||
    value === JOURNEY_STEP.EMPTY
  );
}

export function journeyFromSearch(search: string): JourneyRoute | null {
  const query = new URLSearchParams(search);
  const journey = query.get('journey');
  if (!isJourney(journey)) return null;
  const emptyBalance = query.get('balance') === 'empty';
  if (journey !== JOURNEY.CHAT) return { journey, step: null, emptyBalance };
  const step = query.get('step') ?? JOURNEY_STEP.ANSWER;
  if (!isStep(step)) return null;
  return {
    journey,
    step,
    emptyBalance: emptyBalance || step === JOURNEY_STEP.EMPTY,
  };
}
