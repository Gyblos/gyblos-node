import type { usdcDecimal } from './format';
import type { TokenPoint } from './overview-activity';
import type { Slot } from './range';

type Measured = TokenPoint & {
  paidOut: ReturnType<typeof usdcDecimal> | null;
};
export type PeriodBar = Measured & {
  band: string;
  tick: string;
  blockStart: boolean;
  note?: string;
};

export function periodBars(
  points: readonly Measured[],
  slots: readonly Slot[],
): PeriodBar[] {
  return points.map((point, index) => {
    const slot = slots[index];
    return {
      ...point,
      band: slot?.band ?? '',
      tick: slot?.tick ?? point.day,
      blockStart: slot?.blockStart ?? false,
      ...(slot?.note ? { note: slot.note } : {}),
    };
  });
}
