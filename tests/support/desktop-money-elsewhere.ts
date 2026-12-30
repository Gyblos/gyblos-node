import { requestBuyerFundingRefresh } from '@gyblos/desktop/buyer-funding-refresh';

import {
  moneyChannel as channel,
  MONEY_CASE,
  OTHER_PAYER,
  wallet,
} from './desktop-money-case';
import { SETTLE_MS, sleep } from './desktop-money-host';

const FROM_ANOTHER_APP = [{ channelId: OTHER_PAYER, heldAtomic: '988226' }];

export function firstSearchFails() {
  wallet.elsewhere = undefined;
  wallet.atomic = '1000000';
  wallet.channels = [channel(false, '0')];
}

export const elsewhereCases = (
  listAgain: () => Promise<void>,
  setPayer: (payer: string) => void,
): Record<string, () => Promise<void>> => {
  async function twoApps() {
    wallet.atomic = '0';
    wallet.channels = [{ ...channel(false, '425'), depositAtomic: '999702' }];
    wallet.elsewhere = FROM_ANOTHER_APP;
    await listAgain();
    await sleep(SETTLE_MS);
  }
  async function switchWallet(found: typeof wallet.elsewhere) {
    wallet.elsewhere = [{ channelId: OTHER_PAYER, heldAtomic: '1000000' }];
    await listAgain();
    wallet.silent = true;
    wallet.atomic = '5000000';
    wallet.elsewhere = found;
    wallet.payer = OTHER_PAYER;
    setPayer(OTHER_PAYER);
    await sleep(3 * SETTLE_MS);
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
    [MONEY_CASE.ELSEWHERE_RECHARGE]: async () => {
      wallet.elsewhere = [{ channelId: OTHER_PAYER, heldAtomic: '500000' }];
      await listAgain();
      wallet.atomic = '1000000';
      wallet.elsewhere = [{ channelId: OTHER_PAYER, heldAtomic: '1500000' }];
      await listAgain();
      await sleep(3 * SETTLE_MS);
    },
    [MONEY_CASE.ELSEWHERE_FIRST_FAILS]: async () => {
      wallet.elsewhere = [{ channelId: OTHER_PAYER, heldAtomic: '1000000' }];
      await sleep(3 * SETTLE_MS);
    },
    [MONEY_CASE.ELSEWHERE_EQUAL_TOP_UP]: async () => {
      wallet.elsewhere = [{ channelId: OTHER_PAYER, heldAtomic: '1000000' }];
      await listAgain();
      wallet.atomic = '3000000';
      requestBuyerFundingRefresh();
      await sleep(3 * SETTLE_MS);
    },
    [MONEY_CASE.ELSEWHERE_OTHER_WALLET]: () => switchWallet([]),
    [MONEY_CASE.ELSEWHERE_OTHER_WALLET_UNREAD]: () => switchWallet(undefined),
    [MONEY_CASE.ELSEWHERE_SEARCH_BEHIND]: async () => {
      await twoApps();
      wallet.searchedAtomic = '0';
      wallet.atomic = '938226';
      requestBuyerFundingRefresh();
      await sleep(3 * SETTLE_MS);
      wallet.searchedAtomic = undefined;
      wallet.elsewhere = [];
      await sleep(3 * SETTLE_MS);
    },
    [MONEY_CASE.ELSEWHERE_BALANCE_BEHIND]: async () => {
      await listAgain();
      wallet.searchedAtomic = '1000000';
      wallet.elsewhere = [{ channelId: OTHER_PAYER, heldAtomic: '1000000' }];
      await listAgain();
      await sleep(3 * SETTLE_MS);
      wallet.atomic = '1000000';
      await sleep(3 * SETTLE_MS);
    },
  };
};
