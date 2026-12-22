import { COVERAGE_STATES, type CoverageState } from './constants';

export const measured = (coverage: CoverageState | null | undefined) =>
  coverage === COVERAGE_STATES.FINAL || coverage === COVERAGE_STATES.PARTIAL;

export function firstShown(
  receipts: readonly { coverage: CoverageState | null }[] | null,
  chain: readonly { gyblos: unknown }[],
) {
  const length = Math.max(receipts?.length ?? 0, chain.length);
  for (let index = 0; index < length; index++)
    if (
      (receipts?.[index] &&
        receipts[index]!.coverage !== COVERAGE_STATES.UNKNOWN) ||
      chain[index]?.gyblos
    )
      return index;
  return length;
}
