import { PREVIEW_FUNDING } from './constants';

const JOURNEY_SCREEN = 'chat';

export const JOURNEY = { TOPUP: 'topup', PICK: 'pick', CHAT: 'chat' } as const;
type Journey = (typeof JOURNEY)[keyof typeof JOURNEY];

export const JOURNEY_STEP = {
  PREPARING: 'preparing',
  ANSWER: 'answer',
  RAISED: 'raised',
  LOWERED: 'lowered',
  KEPT: 'kept',
  SENT: 'sent',
} as const;
type JourneyStep = (typeof JOURNEY_STEP)[keyof typeof JOURNEY_STEP];

export const JOURNEY_BALANCE = {
  READY: 'ready',
  LOW: 'low',
  EMPTY: 'empty',
} as const;
type JourneyBalance = (typeof JOURNEY_BALANCE)[keyof typeof JOURNEY_BALANCE];

export type JourneyPrice = { readonly input: number; readonly output: number };
export const JOURNEY_RAISED_PRICE: JourneyPrice = {
  input: 200_000,
  output: 400_000,
};
export const JOURNEY_LOWERED_PRICE: JourneyPrice = {
  input: 112_000,
  output: 224_000,
};

const JOURNEY_TYPICAL_ANSWER = {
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
const PERCENT = { SCALE: 100 } as const;
const USDC_DETAIL = { DECIMALS: 4 } as const;

export type JourneyModel = {
  readonly id: string;
  readonly name: string;
  readonly publisher: string;
  readonly modelId: string;
  readonly seller: string;
  readonly price: JourneyPrice | null;
  readonly raisedPrice: JourneyPrice | null;
  readonly loweredPrice: JourneyPrice | null;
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
    value === JOURNEY_STEP.LOWERED ||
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
  const requested =
    models.find((item) => item.id === query.get('model')) ?? fallback;
  const model =
    journey === JOURNEY.TOPUP && !isPaid(requested) ? fallback : requested;
  const raisable =
    journey === JOURNEY.CHAT &&
    model.raisedPrice !== null &&
    balance !== JOURNEY_BALANCE.EMPTY;
  const lowerable =
    journey === JOURNEY.CHAT &&
    model.loweredPrice !== null &&
    balance !== JOURNEY_BALANCE.EMPTY;
  return {
    journey,
    step:
      (step === JOURNEY_STEP.RAISED && !raisable) ||
      (step === JOURNEY_STEP.LOWERED && !lowerable)
        ? JOURNEY_STEP.ANSWER
        : step,
    balance,
    model,
  };
}

export function journeyQuery(
  route: JourneyRoute,
  current: URLSearchParams = new URLSearchParams(),
): URLSearchParams {
  const query = new URLSearchParams(current);
  query.set('screen', JOURNEY_SCREEN);
  query.set('journey', route.journey);
  query.set('step', route.step);
  query.set('balance', route.balance);
  query.set('model', route.model.id);
  return query;
}

function keepStep(step: JourneyStep): JourneyStep {
  return step === JOURNEY_STEP.RAISED ? JOURNEY_STEP.KEPT : step;
}

export function journeyPickRoute(route: JourneyRoute): JourneyRoute {
  return { ...route, journey: JOURNEY.PICK, step: keepStep(route.step) };
}

export function journeyChatRoute(
  route: JourneyRoute,
  model: JourneyModel,
): JourneyRoute {
  return { ...route, journey: JOURNEY.CHAT, step: keepStep(route.step), model };
}

export function journeyTopUpRoute(
  route: JourneyRoute,
  model: JourneyPaidModel,
): JourneyRoute {
  return {
    ...route,
    journey: JOURNEY.TOPUP,
    step: keepStep(route.step),
    model,
  };
}

export function journeyAcceptRaisedRoute(route: JourneyRoute): JourneyRoute {
  return { ...route, journey: JOURNEY.CHAT, step: JOURNEY_STEP.SENT };
}

export function journeyKeepDraftRoute(route: JourneyRoute): JourneyRoute {
  return { ...route, journey: JOURNEY.CHAT, step: JOURNEY_STEP.KEPT };
}

function sentOrRaisedStep(model: JourneyModel): JourneyStep {
  return model.raisedPrice === null ? JOURNEY_STEP.SENT : JOURNEY_STEP.RAISED;
}

export function journeySubmitRoute(route: JourneyRoute): JourneyRoute | null {
  if (route.step !== JOURNEY_STEP.KEPT || journeyBlocked(route)) {
    return null;
  }
  return {
    ...route,
    journey: JOURNEY.CHAT,
    step: sentOrRaisedStep(route.model),
  };
}

export function journeyChangePercent(from: number, to: number): number {
  return Math.round((to / from - 1) * PERCENT.SCALE);
}

export function journeyPriceNow(route: JourneyRoute): JourneyPrice | null {
  if (route.step === JOURNEY_STEP.SENT && route.model.raisedPrice !== null) {
    return route.model.raisedPrice;
  }
  return route.model.price;
}

export const JOURNEY_READY_DELAY_MS = 1600;

export function journeyReadyRoute(route: JourneyRoute): JourneyRoute | null {
  if (route.step !== JOURNEY_STEP.PREPARING || route.journey !== JOURNEY.CHAT) {
    return null;
  }
  if (journeyBlocked(route)) {
    return { ...route, step: JOURNEY_STEP.KEPT };
  }
  return { ...route, step: sentOrRaisedStep(route.model) };
}

export function journeyLeaveQuery(search: string): string {
  const query = new URLSearchParams(search);
  for (const key of ['journey', 'step', 'balance', 'model']) query.delete(key);
  query.set('screen', 'payments');
  return query.toString();
}
