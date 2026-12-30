import { MAINNET } from '@gyblos/config/network';
import { requestBuyerFundingRefresh } from '@gyblos/desktop/buyer-funding-refresh';
import { CHANNEL_ROWS } from '@gyblos/desktop/channel-rows';
import type { DesktopChannel } from '@gyblos/desktop/channels-model';
import { ComposerFunding } from '@gyblos/desktop/composer-funding-view';
import type { BuyerFunding } from '@gyblos/desktop/funding-model';
import { StatusBalance } from '@gyblos/desktop/status-balance-view';
import { useChatFunding } from '@gyblos/desktop/use-chat-funding';
import { emptyX402 } from '@gyblos/desktop/x402-model';
import { BUYER_CHANNEL_STATES } from '@gyblos/node/constants';

import {
  moneyChannel as channel,
  MONEY_CASE,
  MONEY_PAGE,
  OTHER_PAYER,
  PAYER,
  READ_MS,
  wallet,
} from './desktop-money-case';
import { elsewhereCases, firstSearchFails } from './desktop-money-elsewhere';
import {
  delays,
  installHost,
  LONG_TIMER_MS,
  seen,
  SETTLE_MS,
  SHORT_TIMER_MS,
  sleep,
  text,
  until,
} from './desktop-money-host';
import {
  MoneyScreens,
  openingCases,
  reopenedWith,
} from './desktop-money-opening';
import { refundCases } from './desktop-money-refund';
import { returnedCases, returnedStart } from './desktop-money-returned';
import { asksWith, watchCases, WatchedWallet } from './desktop-money-watch';

type ReactPorts = {
  createElement(
    type: unknown,
    props: object | null,
    ...rest: unknown[]
  ): unknown;
  useState<T>(initial: T): [T, (next: T) => void];
  createRoot(root: HTMLElement): { render(element: unknown): void };
};

const other = (row: DesktopChannel) => ({ ...row, channelId: OTHER_PAYER });
let setBusy: (busy: boolean) => void = () => {};
let setPayer: (payer: string) => void = () => {};
let setActive: (active: boolean) => void = () => {};
let setPreparedAt: (at: number) => void = () => {};
function page({ createElement, useState }: ReactPorts) {
  const [busy, change] = useState(false);
  setBusy = asksWith(change);
  const [payer, changePayer] = useState(wallet.payer);
  setPayer = changePayer;
  const [active, changeActive] = useState(true);
  setActive = changeActive;
  const [preparedAt, changePreparedAt] = useState(0);
  setPreparedAt = changePreparedAt;
  const { shown, loading, funding } = useChatFunding({
    active,
    payer,
    offerId: 'offer',
    busy,
    preparedAt,
  });
  return createElement(
    'main',
    null,
    createElement(WatchedWallet, { payer }),
    createElement(
      'section',
      { id: 'bar' },
      createElement(StatusBalance, {
        payer,
        buyerBusy: busy,
        refreshStatus: () => Promise.resolve(true),
        onPayments: () => {},
        notify: () => {},
      }),
    ),
    createElement(
      'section',
      { id: 'chat' },
      createElement(ComposerFunding, {
        buyer: {
          state: { summary: emptyX402(), policy: null },
          busy: false,
          settled: true,
          run: () => Promise.reject(new Error('unused')),
          stop: () => Promise.resolve(),
          flush: () => {},
          refresh: () => Promise.resolve(true),
        },
        checking: loading,
        ...shown,
      }),
    ),
    createElement(MoneyScreens, {
      payer,
      createElement,
      sendAtomic: funding?.balanceAtomic,
    }),
  );
}

async function openOne() {
  wallet.channels = [channel(true)];
  setBusy(true);
  await sleep(SETTLE_MS);
}

async function listAgain() {
  setBusy(true);
  await sleep(SETTLE_MS);
  setBusy(false);
  await sleep(SETTLE_MS);
}

async function openAfterSleep(atomic: string) {
  seen.sleptMs = CHANNEL_ROWS.openingTotalMs;
  wallet.atomic = atomic;
  await openOne();
}

async function openLong() {
  await openOne();
  await sleep(MONEY_PAGE.OPENING_LIMIT_MS + SETTLE_MS);
}

const cases: Record<string, () => Promise<void>> = {
  ...refundCases(listAgain, (active) => setActive(active)),
  ...elsewhereCases(listAgain, (payer) => setPayer(payer)),
  ...returnedCases(listAgain, (busy) => setBusy(busy)),
  ...openingCases(
    (busy) => setBusy(busy),
    (active) => setActive(active),
  ),
  ...watchCases(
    (busy) => setBusy(busy),
    (payer) => setPayer(payer),
  ),
  [MONEY_CASE.DEPOSIT]: async () => {
    setBusy(true);
    await sleep(SHORT_TIMER_MS);
    wallet.atomic = '1000000';
    wallet.channels = [channel(false)];
    setBusy(false);
    await sleep(SETTLE_MS);
  },
  [MONEY_CASE.DEPOSIT_UNREAD]: async () => {
    setBusy(true);
    await sleep(SHORT_TIMER_MS);
    wallet.silent = true;
    wallet.channels = [channel(false)];
    setBusy(false);
    await sleep(SETTLE_MS);
  },
  [MONEY_CASE.OPENS_LATER]: async () => {
    wallet.channels = [channel(true)];
    setBusy(true);
    await sleep(SHORT_TIMER_MS);
    setBusy(false);
    await sleep(READ_MS / 2);
    wallet.atomic = '1000000';
    wallet.channels = [channel(false)];
    await sleep(SETTLE_MS);
  },
  [MONEY_CASE.MISSED_READ]: async () => {
    wallet.channels = [channel(true)];
    setBusy(true);
    await sleep(SHORT_TIMER_MS);
    setBusy(false);
    await sleep(SETTLE_MS);
    wallet.misses = 1;
    wallet.atomic = '1000000';
    wallet.channels = [channel(false)];
    await sleep(2 * SETTLE_MS);
  },
  [MONEY_CASE.MERGED_READS]: async () => {
    wallet.readMs = SETTLE_MS;
    wallet.channels = [channel(false)];
    wallet.atomic = '1000000';
    setBusy(true);
    await sleep(SHORT_TIMER_MS);
    setBusy(false);
    await sleep(SHORT_TIMER_MS);
    setBusy(true);
    await sleep(SHORT_TIMER_MS);
    wallet.channels = [channel(false), other(channel(false))];
    wallet.atomic = '0';
    wallet.readMs = READ_MS;
    setBusy(false);
    await sleep(2 * SETTLE_MS);
  },
  [MONEY_CASE.SLOW_LIST]: async () => {
    wallet.channels = [channel(true)];
    setBusy(true);
    await sleep(SHORT_TIMER_MS);
    setBusy(false);
    await sleep(SETTLE_MS);
    wallet.listMs = READ_MS;
    wallet.atomic = '1000000';
    wallet.channels = [channel(false)];
    await sleep(2 * SETTLE_MS);
  },
  [MONEY_CASE.OTHER_WALLET]: async () => {
    wallet.channels = [channel(false)];
    wallet.atomic = '1000000';
    setBusy(true);
    await sleep(SHORT_TIMER_MS);
    setBusy(false);
    await sleep(SETTLE_MS);
    wallet.listMs = READ_MS;
    wallet.payer = OTHER_PAYER;
    wallet.atomic = '3000000';
    wallet.channels = [];
    setPayer(OTHER_PAYER);
    await sleep(2 * SETTLE_MS);
  },
  [MONEY_CASE.SLOW_START]: async () => {
    wallet.atomic = '1000000';
    wallet.channels = [channel(false)];
    wallet.readMs = READ_MS;
    await sleep(2 * SETTLE_MS);
  },
  [MONEY_CASE.SPEND]: async () => {
    wallet.channels = [channel(false)];
    wallet.atomic = '1000000';
    setBusy(true);
    await sleep(SHORT_TIMER_MS);
    setBusy(false);
    await sleep(SETTLE_MS);
    seen.reads = 0;
    setBusy(true);
    await sleep(SHORT_TIMER_MS);
    wallet.channels = [channel(false, '20000')];
    setBusy(false);
    await sleep(SETTLE_MS);
  },
  [MONEY_CASE.PICK]: async () => {
    setPreparedAt(Date.now());
    await sleep(READ_MS);
    wallet.atomic = '1000000';
    wallet.channels = [channel(false, '0')];
    await sleep(2 * SETTLE_MS);
  },
  [MONEY_CASE.PICK_IDLE]: async () => {
    seen.lists = 0;
    setPreparedAt(Date.now() - CHANNEL_ROWS.preparedWatchMs + SETTLE_MS / 2);
    await sleep(SETTLE_MS);
    seen.watched = seen.lists;
  },
  [MONEY_CASE.OPENING]: async () => {
    await openOne();
    wallet.atomic = '1000000';
    setBusy(false);
    await sleep(SETTLE_MS);
    wallet.channels = [channel(false)];
    wallet.chainAtomic = '1990000';
    await sleep(SETTLE_MS);
  },
  [MONEY_CASE.OPENING_TOP_UP]: async () => {
    await openOne();
    wallet.atomic = '1000000';
    setBusy(false);
    await sleep(SETTLE_MS);
    wallet.atomic = '2000000';
    wallet.chainAtomic = '3000000';
    setBusy(true);
    await sleep(SHORT_TIMER_MS);
    setBusy(false);
    await sleep(SETTLE_MS);
  },
  [MONEY_CASE.OPENING_LONG]: openLong,
  [MONEY_CASE.OPENING_CLOCK_BACK]: async () => {
    seen.sleptMs = -CHANNEL_ROWS.openingTotalMs;
    await openLong();
  },
  [MONEY_CASE.OPENING_AFTER_IDLE]: () => {
    wallet.chainAtomic = '1300000';
    return openAfterSleep('1300000');
  },
  [MONEY_CASE.OPENING_AFTER_SLEEP]: () => openAfterSleep('1000000'),
  [MONEY_CASE.OPENING_OLD_READING]: async () => {
    const settled = channel(false, '0');
    wallet.channels = [{ ...settled, state: BUYER_CHANNEL_STATES.UNCERTAIN }];
    setBusy(true);
    await sleep(SETTLE_MS);
    seen.sleptMs = CHANNEL_ROWS.openingTotalMs;
    wallet.atomic = '1300000';
    wallet.chainAtomic = '2300000';
    wallet.channels = [settled];
    setBusy(false);
    await sleep(READ_MS / 2);
    wallet.channels = [settled, other(channel(true))];
    setBusy(true);
    await sleep(SETTLE_MS);
  },
  [MONEY_CASE.OPENING_RENEWED]: async () => {
    seen.sleptMs = CHANNEL_ROWS.openingTotalMs;
    wallet.atomic = '3000000';
    wallet.chainAtomic = '3000000';
    setBusy(true);
    await sleep(SETTLE_MS);
    wallet.channels = [channel(true)];
    setBusy(false);
    await sleep(SETTLE_MS);
  },
  [MONEY_CASE.OPENING_AFTER_SPENT]: async () => {
    wallet.atomic = '1000000';
    wallet.chainAtomic = '1000000';
    wallet.channels = [channel(false, '1000000'), other(channel(true))];
    setBusy(true);
    await sleep(SETTLE_MS);
  },
  [MONEY_CASE.OPENING_OTHER_WALLET]: async () => {
    await openOne();
    wallet.payer = OTHER_PAYER;
    wallet.atomic = '2000000';
    wallet.chainAtomic = '3000000';
    setPayer(OTHER_PAYER);
    await until(() => /Total USDC Unknown .*1\.00 opening/.test(text('chat')));
  },
  [MONEY_CASE.SELLER_UNREAD]: async () => {
    wallet.sellerSilent = true;
    wallet.atomic = '1000000';
    wallet.channels = [channel(false)];
    wallet.chainAtomic = '1990000';
    requestBuyerFundingRefresh();
    await sleep(2 * SETTLE_MS);
  },
  [MONEY_CASE.BUYER_STOPPED]: async () => {
    wallet.silent = true;
    requestBuyerFundingRefresh();
    await sleep(2 * SETTLE_MS);
  },
  [MONEY_CASE.OUTAGE]: async () => {
    await sleep(2 * SETTLE_MS);
  },
};

export async function startMoneyPage(react: ReactPorts) {
  const name = location.hash.slice(1);
  const outage = name === MONEY_CASE.OUTAGE;
  const slowStart = name === MONEY_CASE.SLOW_START;
  if (slowStart) wallet.readMs = SETTLE_MS;
  reopenedWith(name);
  returnedStart(name);
  if (name === MONEY_CASE.ELSEWHERE_FIRST_FAILS) firstSearchFails();
  installHost();
  const root = document.createElement('div');
  root.id = 'root';
  document.body.append(root);
  const frames: string[] = [];
  const chain: string[] = [];
  const note = () => {
    const frame = [text('bar'), text('chat')]
      .concat(document.getElementById('screens') ? text('screens') : [])
      .join(MONEY_PAGE.SEPARATOR);
    if (frames.at(-1) === frame) return;
    frames.push(frame);
    chain.push(wallet.chainAtomic);
  };
  new MutationObserver(note).observe(root, {
    childList: true,
    subtree: true,
    characterData: true,
  });
  react.createRoot(root).render(react.createElement(() => page(react), null));
  if (slowStart) await sleep(SHORT_TIMER_MS);
  else if (!outage) await sleep(SETTLE_MS);
  frames.length = 0;
  chain.length = 0;
  note();
  await cases[name]?.();
  const output = document.createElement('script');
  output.type = 'application/json';
  output.id = MONEY_PAGE.RESULT_ID;
  const settledLists = seen.lists;
  await sleep(LONG_TIMER_MS / 4);
  output.textContent = JSON.stringify({
    frames,
    chain,
    delays,
    reads: seen.reads,
    watched: seen.watched,
    quiet: seen.quiet,
    listed: seen.listed,
    listsAfter: seen.lists - settledLists,
  });
  document.body.append(output);
  document.documentElement.dataset.probePassed = 'done';
}
