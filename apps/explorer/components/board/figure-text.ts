import {
  FLOW_FORMATS,
  ZERO_USDC,
  type FlowKind,
  type FlowValue,
} from './constants';

const LOCALE = 'en-US';
const SMALLEST_AVERAGE = 0.1;

export function flowFormat(value: Exclude<FlowValue, null>, kind: FlowKind) {
  return kind === 'usdc' && Number(value) === 0
    ? ZERO_USDC
    : FLOW_FORMATS[kind];
}

export function figureText(value: FlowValue, kind: FlowKind): string {
  if (value === null) return 'No observation';
  const amount = Number(value);
  if (kind === 'price' && amount === 0) return 'Free';
  if (kind === 'average' && amount > 0 && amount < SMALLEST_AVERAGE / 2)
    return `< ${SMALLEST_AVERAGE}`;
  return new Intl.NumberFormat(LOCALE, flowFormat(value, kind)).format(amount);
}
