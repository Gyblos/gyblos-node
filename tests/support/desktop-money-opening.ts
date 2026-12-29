import { BillingBalance } from '@gyblos/desktop/billing-balance-view';
import { channelMoneyKey } from '@gyblos/desktop/channel-rows';
import type { DesktopChannel } from '@gyblos/desktop/channels-model';
import { WalletOverview } from '@gyblos/desktop/payment-methods-view';
import { useBuyerFunding } from '@gyblos/desktop/use-buyer-funding';
import { useChannels } from '@gyblos/desktop/use-channels';
import { WalletDetails } from '@gyblos/desktop/wallet-details-view';
import { BUYER_CHANNEL_STATES } from '@gyblos/node/constants';

import {
  MONEY_CASE,
  moneyChannel,
  OTHER_PAYER,
  wallet,
} from './desktop-money-case';
import { SETTLE_MS, sleep } from './desktop-money-host';

const STUCK_MS = 4 * SETTLE_MS;
const WITH_SCREENS = [
  MONEY_CASE.FIRST_PURCHASE,
  MONEY_CASE.DEPOSIT_MOVED,
  MONEY_CASE.OPENING_FAILS,
  MONEY_CASE.REOPENED_BEFORE,
  MONEY_CASE.REOPENED_AFTER,
  MONEY_CASE.REOPENED_FAILS,
  MONEY_CASE.REOPENED_UNLISTED,
  MONEY_CASE.REOPENED_STUCK,
  MONEY_CASE.REOPENED_OUTAGE,
  MONEY_CASE.SCANS_IDLE_MINUTE,
  MONEY_CASE.RETURNED,
  MONEY_CASE.RETURNED_BEFORE_START,
  MONEY_CASE.RETURNED_LATE,
  MONEY_CASE.RECHARGE_LANDED,
] as const;

const prepared: DesktopChannel = { ...moneyChannel(true), channelId: '' };
const sent = moneyChannel(true);
const open = moneyChannel(false, '0');

export function reopenedWith(name: string) {
  if (!name.startsWith('reopened-')) return;
  wallet.channels = [sent];
  if (name === MONEY_CASE.REOPENED_UNLISTED) wallet.listsFail = true;
  if (name === MONEY_CASE.REOPENED_AFTER || wallet.listsFail)
    wallet.atomic = '1000000';
}

type Create = (
  type: unknown,
  props: object | null,
  ...rest: unknown[]
) => unknown;

function Screens({
  payer,
  createElement,
  sendAtomic,
}: {
  payer: string;
  createElement: Create;
  sendAtomic?: string | null;
}) {
  const channels = useChannels(() => {}, true);
  const observation = useBuyerFunding(payer, undefined, true, {
    followRefresh: true,
    rereadOn: channelMoneyKey(channels.list),
  });
  const views = [
    [
      BillingBalance,
      { observation, channels, notify: () => {}, onAddFunds: () => {} },
    ],
    [
      WalletOverview,
      { observation, onAddFunds: () => {}, onDetails: () => {} },
    ],
    [WalletDetails, { observation, onBackup: () => {}, onAddFunds: () => {} }],
  ] as const;
  return createElement(
    'section',
    { id: 'screens' },
    ...views.map(([view, props]) => createElement(view, props)),
    createElement('p', null, 'Send decides with ' + (sendAtomic ?? 'nothing')),
  );
}

export function MoneyScreens(props: Parameters<typeof Screens>[0]) {
  const name = location.hash.slice(1);
  return WITH_SCREENS.some((shown) => shown === name)
    ? props.createElement(Screens, props)
    : null;
}

async function show(channels: DesktopChannel[], atomic = wallet.atomic) {
  wallet.channels = channels;
  wallet.atomic = atomic;
  await sleep(SETTLE_MS);
}

export const openingCases = (
  setBusy: (busy: boolean) => void,
  setActive: (active: boolean) => void,
): Record<string, () => Promise<void>> => ({
  [MONEY_CASE.FIRST_PURCHASE]: async () => {
    setBusy(true);
    await show([prepared]);
    await show([sent]);
    await show([sent], '1000000');
    await show([open]);
    setBusy(false);
    await sleep(SETTLE_MS);
  },
  [MONEY_CASE.DEPOSIT_MOVED]: async () => {
    const before = {
      ...open,
      sellerNodeId: 'cd'.repeat(32),
      channelId: OTHER_PAYER,
    };
    const returned = {
      ...before,
      state: BUYER_CHANNEL_STATES.RETURNING,
      refundSettled: true,
    };
    const closed = { ...before, state: BUYER_CHANNEL_STATES.CLOSED };
    setBusy(true);
    await show([returned]);
    await show([returned, prepared]);
    await show([closed, sent]);
    await show([closed, sent], '1000000');
    await show([closed, open]);
    setBusy(false);
    await sleep(SETTLE_MS);
  },
  [MONEY_CASE.OPENING_FAILS]: async () => {
    setBusy(true);
    await show([sent]);
    await show([]);
    setBusy(false);
    await sleep(SETTLE_MS);
  },
  [MONEY_CASE.LEFT_CHAT_OPENS]: async () => {
    setBusy(true);
    await show([sent]);
    setActive(false);
    await show([sent], '1000000');
    await show([open]);
  },
  [MONEY_CASE.LEFT_CHAT_FAILS]: async () => {
    setBusy(true);
    await show([sent]);
    setActive(false);
    await show([]);
    setActive(true);
    await sleep(SETTLE_MS);
  },
  [MONEY_CASE.REOPENED_BEFORE]: () => show([open], '1000000'),
  [MONEY_CASE.REOPENED_AFTER]: () => show([open]),
  [MONEY_CASE.REOPENED_UNLISTED]: () => show([open]),
  [MONEY_CASE.REOPENED_FAILS]: () => show([]),
  [MONEY_CASE.REOPENED_STUCK]: () => sleep(STUCK_MS),
  [MONEY_CASE.REOPENED_OUTAGE]: async () => {
    wallet.silent = true;
    await show([open], '1000000');
    await sleep(STUCK_MS);
  },
});
