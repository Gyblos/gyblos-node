import type { ChainTx } from './chain-txs-shape';
import { CHAIN_TXS, type CoverageState } from './constants';
import { measured } from './overview-activity';

export function noPayoutsText(
  read: readonly Pick<ChainTx, 'kind' | 'amount'>[],
  older: boolean,
) {
  if (read.some(({ kind, amount }) => kind === 'distribute' && amount !== 0n))
    return 'The latest payouts have no amount of their own.';
  return older
    ? `No payouts in the latest ${CHAIN_TXS.sumRows} transactions.`
    : 'No payouts yet.';
}

export const noReceivedText = (exact: boolean) =>
  exact
    ? 'No payouts in this range.'
    : 'The payouts of this range could not be added up.';

export function noUnservedText(
  days: readonly { coverage: CoverageState | null }[],
) {
  if (!days.some((day) => measured(day.coverage)))
    return 'No complete day measured yet.';
  return days.every((day) => measured(day.coverage))
    ? 'Every request found a seller.'
    : 'None recorded, but some days were not measured.';
}
