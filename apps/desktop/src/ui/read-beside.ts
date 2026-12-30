import type { DesktopChannelList } from '../channels-model';
import type { BuyerFunding } from '../funding/model';

export type ShownBalance = Pick<
  BuyerFunding,
  'balanceAtomic' | 'lastBalanceAtomic'
>;

export function readBeside(
  list: DesktopChannelList | null,
  funding: ShownBalance | null,
) {
  const shown = funding?.balanceAtomic ?? funding?.lastBalanceAtomic;
  return (
    !list?.wallet || shown === undefined || shown === list.wallet.balanceAtomic
  );
}
