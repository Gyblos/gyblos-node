import type { listChannels } from '@gyblos/desktop/opening-money';
import { BUYER_CHANNEL_STATES } from '@gyblos/node/constants';

export type Row = Parameters<typeof listChannels>[1][number];
export const DEPOSIT = 100n;

export const row = (
  id: string,
  deposit: bigint,
  change: Partial<Row> = {},
): Row => ({
  sellerNodeId: 'seller ' + id,
  channelId: id,
  depositAtomic: String(deposit),
  usedAtomic: '0',
  returnsAtomic: null,
  depositPending: false,
  refundSettled: false,
  state: BUYER_CHANNEL_STATES.OPEN,
  ...change,
});
export const opening = (deposit = DEPOSIT, id = 'new') =>
  row(id, deposit, {
    channelId: '',
    depositPending: true,
    state: BUYER_CHANNEL_STATES.OPENING,
  });
