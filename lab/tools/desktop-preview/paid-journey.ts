import { PREVIEW_FUNDING } from './constants';

export const JOURNEY_SCREEN = 'chat';

export const JOURNEY = { TOPUP: 'topup', PICK: 'pick', CHAT: 'chat' } as const;
export type Journey = (typeof JOURNEY)[keyof typeof JOURNEY];

export const JOURNEY_STEP = {
  PREPARING: 'preparing',
  ANSWER: 'answer',
  RAISED: 'raised',
  KEPT: 'kept',
  SENT: 'sent',
} as const;
export type JourneyStep = (typeof JOURNEY_STEP)[keyof typeof JOURNEY_STEP];

export const JOURNEY_BALANCE = {
  READY: 'ready',
  LOW: 'low',
  EMPTY: 'empty',
} as const;
export type JourneyBalance =
  (typeof JOURNEY_BALANCE)[keyof typeof JOURNEY_BALANCE];

export type JourneyPrice = { readonly input: number; readonly output: number };
export const JOURNEY_RAISED_PRICE: JourneyPrice = {
  input: 200_000,
  output: 400_000,
};

export const JOURNEY_TYPICAL_ANSWER = {
  INPUT_TOKENS: 1_000,
  OUTPUT_TOKENS: 500,
} as const;
export const JOURNEY_BALANCE_ATOMIC = {
  READY: PREVIEW_FUNDING.READY_ATOMIC,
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

export type JourneyModel = {
  readonly id: string;
  readonly name: string;
  readonly publisher: string;
  readonly modelId: string;
  readonly seller: string;
  readonly price: JourneyPrice | null;
  readonly raisedPrice: JourneyPrice | null;
};
export type JourneyPaidModel = JourneyModel & { readonly price: JourneyPrice };

export type JourneyRoute = {
  readonly journey: Journey;
  readonly step: JourneyStep;
  readonly balance: JourneyBalance;
  readonly model: JourneyModel;
};

export function isPaid(model: JourneyModel): model is JourneyPaidModel {
  return model.price !== null;
}

export function journeyBalanceAtomic(balance: JourneyBalance): number {
  if (balance === JOURNEY_BALANCE.EMPTY) return JOURNEY_BALANCE_ATOMIC.EMPTY;
  return balance === JOURNEY_BALANCE.LOW
    ? JOURNEY_BALANCE_ATOMIC.LOW
    : JOURNEY_BALANCE_ATOMIC.READY;
}

export function journeyBlocked(route: JourneyRoute): boolean {
  return isPaid(route.model) && route.balance === JOURNEY_BALANCE.EMPTY;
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
    value === JOURNEY_STEP.RAISED ||
    value === JOURNEY_STEP.KEPT ||
    value === JOURNEY_STEP.SENT
  );
}

function isBalance(value: string): value is JourneyBalance {
  return (
    value === JOURNEY_BALANCE.READY ||
    value === JOURNEY_BALANCE.LOW ||
    value === JOURNEY_BALANCE.EMPTY
  );
}

const PRICE_CHANGE_STEPS: readonly JourneyStep[] = [
  JOURNEY_STEP.RAISED,
  JOURNEY_STEP.KEPT,
  JOURNEY_STEP.SENT,
];

export function journeyFromSearch(
  search: string,
  models: readonly JourneyModel[],
): JourneyRoute | null {
  const query = new URLSearchParams(search);
  const screen = query.get('screen');
  if (screen !== null && screen !== JOURNEY_SCREEN) return null;
  const journey = query.get('journey');
  if (!isJourney(journey)) return null;
  const step = query.get('step') ?? JOURNEY_STEP.ANSWER;
  const balance = query.get('balance') ?? JOURNEY_BALANCE.READY;
  if (!isStep(step) || !isBalance(balance)) return null;
  const fallback = models.find(isPaid);
  if (!fallback) return null;
  const model =
    models.find((item) => item.id === query.get('model')) ?? fallback;
  const priceChange = PRICE_CHANGE_STEPS.includes(step);
  return {
    journey,
    step:
      priceChange && model.raisedPrice === null ? JOURNEY_STEP.ANSWER : step,
    balance,
    model,
  };
}

export function journeyQuery(route: JourneyRoute): URLSearchParams {
  return new URLSearchParams({
    screen: JOURNEY_SCREEN,
    journey: route.journey,
    step: route.step,
    balance: route.balance,
    model: route.model.id,
  });
}

export function journeyPickRoute(route: JourneyRoute): JourneyRoute {
  return { ...route, journey: JOURNEY.PICK, step: JOURNEY_STEP.ANSWER };
}

export function journeyChatRoute(
  route: JourneyRoute,
  model: JourneyModel,
): JourneyRoute {
  return { ...route, journey: JOURNEY.CHAT, step: JOURNEY_STEP.ANSWER, model };
}

export function journeyTopUpRoute(
  route: JourneyRoute,
  model: JourneyPaidModel,
): JourneyRoute {
  return { ...route, journey: JOURNEY.TOPUP, step: JOURNEY_STEP.ANSWER, model };
}

export function journeyAcceptRaisedRoute(route: JourneyRoute): JourneyRoute {
  return { ...route, journey: JOURNEY.CHAT, step: JOURNEY_STEP.SENT };
}

export function journeyKeepDraftRoute(route: JourneyRoute): JourneyRoute {
  return { ...route, journey: JOURNEY.CHAT, step: JOURNEY_STEP.KEPT };
}
