import { requestBuyerFundingRefresh } from '@gyblos/desktop/buyer-funding-refresh';

import {
  moneyChannel as channel,
  MONEY_CASE,
  OTHER_PAYER,
  wallet,
} from './desktop-money-case';
import { SETTLE_MS, sleep } from './desktop-money-host';

const FROM_ANOTHER_APP = [{ channelId: OTHER_PAYER, heldAtomic: '988226' }];

export const elsewhereCases = (
  listAgain: () => Promise<void>,
): Record<string, () => Promise<void>> => {
  async function twoApps() {
    wallet.atomic = '0';
    wallet.channels = [{ ...channel(false, '425'), depositAtomic: '999702' }];
    wallet.elsewhere = FROM_ANOTHER_APP;
    await listAgain();
    await sleep(SETTLE_MS);
  }
  return {
    [MONEY_CASE.ELSEWHERE]: twoApps,
    [MONEY_CASE.ELSEWHERE_UNREAD]: async () => {
      wallet.elsewhere = undefined;
      wallet.atomic = '1000000';
      wallet.channels = [channel(false)];
      await listAgain();
      await sleep(SETTLE_MS);
    },
    [MONEY_CASE.ELSEWHERE_MISSED]: async () => {
      await twoApps();
      wallet.elsewhere = undefined;
      await listAgain();
    },
    [MONEY_CASE.ELSEWHERE_REFUND]: async () => {
      await twoApps();
      wallet.atomic = '988226';
      wallet.elsewhere = [];
      requestBuyerFundingRefresh();
      await sleep(2 * SETTLE_MS);
    },
  };
};
