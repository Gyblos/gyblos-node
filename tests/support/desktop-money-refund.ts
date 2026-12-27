import { requestBuyerFundingRefresh } from '@gyblos/desktop/buyer-funding-refresh';
import { CHANNEL_ROWS } from '@gyblos/desktop/channel-rows';

import {
  moneyChannel as channel,
  MONEY_CASE,
  MONEY_PAGE,
  OTHER_PAYER,
  READ_MS,
  wallet,
} from './desktop-money-case';
import { seen, SETTLE_MS, sleep } from './desktop-money-host';

async function receive(atomic: string) {
  wallet.atomic = atomic;
  requestBuyerFundingRefresh();
  await sleep(SETTLE_MS);
}

export const refundCases = (
  listAgain: () => Promise<void>,
  showChat: (active: boolean) => void,
): Record<string, () => Promise<void>> => ({
  [MONEY_CASE.UNSEEN_REFUND]: async () => {
    const held = channel(false, '200000');
    wallet.channels = [held];
    wallet.chainAtomic = '2800000';
    await listAgain();
    wallet.atomic = '2800000';
    seen.sleptMs = CHANNEL_ROWS.openingTotalMs;
    await listAgain();
    const next = { ...channel(true), channelId: OTHER_PAYER };
    wallet.channels = [held, next];
    await listAgain();
    wallet.atomic = '1800000';
    wallet.channels = [
      held,
      { ...channel(false, '0'), channelId: OTHER_PAYER },
    ];
    await listAgain();
    wallet.channels = wallet.channels.slice(1);
    await listAgain();
  },
  [MONEY_CASE.REFUND_WHILE_OPENING]: async () => {
    const held = channel(false, '200000');
    wallet.channels = [held];
    await listAgain();
    const next = { ...channel(true), channelId: OTHER_PAYER };
    wallet.channels = [held, next];
    await listAgain();
    await receive('1800000');
    wallet.listMs = SETTLE_MS / 2;
    wallet.channels = [
      held,
      { ...channel(false, '0'), channelId: OTHER_PAYER },
    ];
    await listAgain();
    await sleep(SETTLE_MS);
  },
  [MONEY_CASE.REFUND_SLOW_LIST]: async () => {
    wallet.channels = [channel(false, '200000')];
    await listAgain();
    await receive('2800000');
    wallet.listMs = READ_MS;
    wallet.channels = [];
    await sleep(2 * SETTLE_MS);
  },
  [MONEY_CASE.REFUND_LEFT_CHAT]: async () => {
    wallet.channels = [channel(false, '200000')];
    await listAgain();
    seen.lists = 0;
    await receive('2800000');
    seen.watched = seen.lists;
    showChat(false);
    await sleep(SETTLE_MS);
  },
  [MONEY_CASE.REFUND_BACK_LATE]: async () => {
    wallet.channels = [channel(false, '200000')];
    await listAgain();
    await receive('2800000');
    showChat(false);
    await sleep(MONEY_PAGE.OPENING_LIMIT_MS + SETTLE_MS);
    wallet.channels = [];
    wallet.listMs = SETTLE_MS / 2;
    showChat(true);
    await sleep(2 * SETTLE_MS);
  },
  [MONEY_CASE.EQUAL_TOP_UP]: async () => {
    wallet.channels = [channel(false, '0')];
    wallet.chainAtomic = '4000000';
    await listAgain();
    for (
      let ms = 0;
      ms <= MONEY_PAGE.OPENING_LIMIT_MS + SETTLE_MS;
      ms += SETTLE_MS
    )
      await receive('3000000');
  },
});
