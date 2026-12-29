import { TOKEN_PROGRAM_ADDRESS } from '@gyblos/config/solana-programs';
import { requestBuyerFundingRefresh } from '@gyblos/desktop/buyer-funding-refresh';
import type { DesktopChannel } from '@gyblos/desktop/channels-model';
import { BUYER_CHANNEL_STATES } from '@gyblos/node/constants';

import {
  MONEY_CASE,
  MONEY_PAGE,
  moneyChannel,
  OTHER_PAYER,
  PAYER,
  wallet,
} from './desktop-money-case';
import { SETTLE_MS, sleep } from './desktop-money-host';
import { scanCases, scansStart } from './desktop-money-scans';

const LEFT = '988183';
const held = (
  channelId: string,
  depositAtomic: string,
  heldAtomic = depositAtomic,
) => ({ channelId, depositAtomic, heldAtomic });
const other = held(TOKEN_PROGRAM_ADDRESS, '999702');
const old: DesktopChannel = {
  ...moneyChannel(false, '43'),
  depositAtomic: '988226',
  state: BUYER_CHANNEL_STATES.RETURNING,
};
const next = (pending: boolean): DesktopChannel => ({
  ...moneyChannel(pending, '0'),
  sellerNodeId: 'cd'.repeat(32),
  channelId: OTHER_PAYER,
  depositAtomic: LEFT,
});
const recharged = { ...moneyChannel(false, '0'), depositAtomic: '500000' };

export function returnedStart(name: string) {
  scansStart(name);
  if (name === MONEY_CASE.OUTAGE) wallet.atomic = null;
  if (name === MONEY_CASE.UNSEEN_REFUND)
    wallet.channels = [moneyChannel(false, '200000')];
  if (name === MONEY_CASE.RECHARGE_LANDED) {
    wallet.atomic = '1000000';
    wallet.channels = [recharged];
    wallet.onChain = [held(PAYER, '500000')];
  } else if (name === MONEY_CASE.RETURNED_BEFORE_START) {
    wallet.atomic = LEFT;
    wallet.channels = [old];
    wallet.onChain = [other];
  } else if (
    name === MONEY_CASE.RETURNED ||
    name === MONEY_CASE.RETURNED_LATE
  ) {
    wallet.atomic = '0';
    wallet.channels = [old];
    wallet.onChain = [other, held(PAYER, old.depositAtomic)];
  }
}

export function returnedCases(
  listAgain: () => Promise<void>,
  busy: (busy: boolean) => void,
): Record<string, () => Promise<void>> {
  async function refunded() {
    wallet.atomic = LEFT;
    wallet.onChain = [other];
    requestBuyerFundingRefresh();
    await sleep(2 * SETTLE_MS);
  }
  async function openNext() {
    wallet.channels = [old, next(true)];
    await listAgain();
    wallet.atomic = '0';
    wallet.onChain = [other, held(OTHER_PAYER, LEFT)];
    await listAgain();
    wallet.channels = [old, next(false)];
    await listAgain();
  }
  return {
    ...scanCases(busy),
    [MONEY_CASE.RETURNED]: async () => {
      await refunded();
      await openNext();
    },
    [MONEY_CASE.RETURNED_BEFORE_START]: openNext,
    [MONEY_CASE.RETURNED_LATE]: async () => {
      await refunded();
      await sleep(MONEY_PAGE.OPENING_LIMIT_MS + 2 * SETTLE_MS);
    },
    [MONEY_CASE.RECHARGE_LANDED]: async () => {
      wallet.atomic = '500000';
      wallet.onChain = [held(PAYER, '1000000')];
      requestBuyerFundingRefresh();
      await sleep(2 * SETTLE_MS);
    },
  };
}
