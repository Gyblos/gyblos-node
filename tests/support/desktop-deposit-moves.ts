import type { DesktopChannel } from '@gyblos/desktop/channels-model';
import { BUYER_CHANNEL_STATES } from '@gyblos/node/constants';

import {
  moneyChannel,
  OTHER_PAYER,
  PAYER,
  THIRD_PAYER,
} from './desktop-money-case';

const { CLOSED, OPENING, RETURNING } = BUYER_CHANNEL_STATES;
const USED = 20_000;
export const DEPOSITS = [
  { channelId: PAYER, deposit: 1_000_000 },
  { channelId: OTHER_PAYER, deposit: 980_000 },
  { channelId: THIRD_PAYER, deposit: 960_000 },
] as const;

function rowOf(at: number, row: Partial<DesktopChannel> = {}): DesktopChannel {
  const { channelId, deposit } = DEPOSITS[at]!;
  return {
    ...moneyChannel(false, String(USED)),
    channelId,
    depositAtomic: String(deposit),
    returnsAtomic: String(deposit - USED),
    ...row,
  };
}

export function depositMoves(index: number) {
  const over = DEPOSITS.slice(0, index).map((_, at) =>
    rowOf(at, { state: CLOSED }),
  );
  const { deposit } = DEPOSITS[index]!;
  const unused = { usedAtomic: '0', returnsAtomic: String(deposit) };
  const pending = { ...unused, state: OPENING, depositPending: true };
  const ending = (refundSettled: boolean) => [
    ...over.slice(0, -1),
    rowOf(index - 1, { state: RETURNING, refundSettled }),
  ];
  return {
    returning: index === 0 ? [] : ending(false),
    settled: index === 0 ? [] : ending(true),
    opening: [...over, rowOf(index, pending)],
    open: [...over, rowOf(index, unused)],
    paid: [...over, rowOf(index)],
  };
}
