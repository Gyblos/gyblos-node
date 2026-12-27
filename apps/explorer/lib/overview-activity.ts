import { COVERAGE_STATES, type CoverageState } from './constants';

export const measured = (coverage: CoverageState | null | undefined) =>
  coverage === COVERAGE_STATES.FINAL || coverage === COVERAGE_STATES.PARTIAL;

export function firstShown(
  receipts: readonly { coverage: CoverageState | null }[] | null,
  chain: readonly { gyblos: unknown }[],
) {
  const first = receipts?.findIndex(
    ({ coverage }, index) =>
      coverage !== COVERAGE_STATES.UNKNOWN || chain[index]?.gyblos,
  );
  return Math.max(first ?? 0, 0);
}
