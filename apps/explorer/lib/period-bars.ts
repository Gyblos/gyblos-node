import { CHAIN_NOTES } from './constants';
import type { usdcDecimal } from './format';
import type { TokenPoint } from './overview-activity';
import type { Slot } from './range';

type Measured = TokenPoint & {
  paidOut: ReturnType<typeof usdcDecimal> | null;
  paidNote?: string;
};
export type PeriodBar = Measured & {
  band: string;
  tick: string;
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
      ...(slot?.note ? { note: slot.note } : {}),
    };
  });
}

export function payoutNotes(
  slots: readonly { note?: string }[],
  paid: readonly (bigint | null)[],
) {
  return slots.map((slot, index) =>
    paid[index] == null ? CHAIN_NOTES.unindexed : slot.note,
  );
}

export const barNote = (
  bar: { note?: string; paidNote?: string },
  metric: string,
) => (metric === 'paidOut' ? bar.paidNote : bar.note);
