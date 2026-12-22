// Animated figures (NumberFlow): each kind's Intl format. USDC keeps its 6 decimals.
export const FLOW_FORMATS = {
  count: {},
  compact: { notation: 'compact', maximumFractionDigits: 1 },
  percent: { style: 'percent', maximumFractionDigits: 1 },
  average: { maximumFractionDigits: 1 },
  usdc: {
    style: 'currency',
    currency: 'USD',
    minimumFractionDigits: 6,
    maximumFractionDigits: 6,
  },
  price: {
    style: 'currency',
    currency: 'USD',
    minimumFractionDigits: 4,
    maximumFractionDigits: 6,
  },
} as const;
export const ZERO_USDC = {
  style: 'currency',
  currency: 'USD',
  maximumFractionDigits: 0,
} as const;

export const MOTION = {
  easing: 'cubic-bezier(.2,.8,.2,1)',
  figureMs: 600,
  fadeMs: 240,
  staggerMs: 12,
} as const;

export type FlowKind = keyof typeof FLOW_FORMATS;
export type FlowValue = number | `${number}` | null;

export interface Figure {
  value: Exclude<FlowValue, null>;
  kind: FlowKind;
  prefix?: string;
  suffix?: string;
}

export type SidesFigure =
  | { single: Figure }
  | { paid: Figure | null; free: Figure | null };

export interface ChartPoint {
  id: string;
  label: string;
  tick: string;
  note?: string;
  values: (number | null)[];
}

// A bar's hue: the default blue, violet for free use, green for money.
export const TONE_CLASS = {
  chart: 'bg-chart',
  free: 'bg-free',
  money: 'bg-money',
} as const;
export type Tone = keyof typeof TONE_CLASS;
