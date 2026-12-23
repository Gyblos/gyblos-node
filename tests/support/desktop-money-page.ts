import { MAINNET } from '@gyblos/config/network';
import { requestBuyerFundingRefresh } from '@gyblos/desktop/buyer-funding-refresh';
import { CHANNEL_ROWS } from '@gyblos/desktop/channel-rows';
import type { DesktopChannel } from '@gyblos/desktop/channels-model';
import { ComposerFunding } from '@gyblos/desktop/composer-funding-view';
import type { BuyerFunding } from '@gyblos/desktop/funding-model';
import { StatusBalance } from '@gyblos/desktop/status-balance-view';
import { useChatFunding } from '@gyblos/desktop/use-chat-funding';
import { emptyX402 } from '@gyblos/desktop/x402-model';

import {
  moneyChannel as channel,
  MONEY_CASE,
  MONEY_PAGE,
  OTHER_PAYER,
  PAYER,
  READ_MS,
  wallet,
} from './desktop-money-case';

type ReactPorts = {
  createElement(
    type: unknown,
    props: object | null,
    ...rest: unknown[]
  ): unknown;
  useState<T>(initial: T): [T, (next: T) => void];
  createRoot(root: HTMLElement): { render(element: unknown): void };
};

const LONG_TIMER_MS = 1000;
const SHORT_TIMER_MS = 40;
const SETTLE_MS = 600;

let lists = 0;
let watched = 0;
let reads = 0;
let underlying: Promise<string | null> | undefined;
function walletRead() {
  reads++;
  underlying ??= (async () => {
    const { atomic, readMs } = wallet;
    await sleep(readMs);
    underlying = undefined;
    return atomic;
  })();
  return underlying;
}
const delays: number[] = [];
const nativeTimeout = window.setTimeout.bind(window);
const nativeInterval = window.setInterval.bind(window);
const sleep = (ms: number) =>
  new Promise<void>((resolve) => void nativeTimeout(resolve, ms));

function installHost() {
  Object.assign(window, {
    setTimeout: (run: () => void, ms = 0) => {
      if (ms < LONG_TIMER_MS) return nativeTimeout(run, ms);
      const opening =
        ms === CHANNEL_ROWS.openingTotalMs &&
        location.hash.slice(1) !== MONEY_CASE.OUTAGE;
      return nativeTimeout(
        () => {
          delays.push(ms);
          run();
        },
        opening ? MONEY_PAGE.OPENING_LIMIT_MS : SHORT_TIMER_MS,
      );
    },
    setInterval: (run: () => void, ms = 0) =>
      nativeInterval(run, ms < LONG_TIMER_MS ? ms : SHORT_TIMER_MS),
    desktopFunding: {
      balance: async (offerId?: string): Promise<BuyerFunding | null> => {
        const silent =
          wallet.silent ||
          wallet.misses > 0 ||
          (wallet.sellerSilent && offerId !== undefined);
        if (wallet.misses > 0) wallet.misses--;
        const atomic = await walletRead();
        if (silent) return null;
        return {
          network: MAINNET,
          payer: wallet.payer,
          balanceAtomic: atomic,
          faucetAvailable: false,
          channelRemainingAtomic: null,
          ...(atomic === null && { lastBalanceAtomic: '2000000' }),
        };
      },
    },
    desktopChannels: {
      list: async () => {
        lists++;
        const channels = [...wallet.channels];
        await sleep(wallet.listMs);
        return { channels, solLamports: null };
      },
    },
  });
}

let setBusy: (busy: boolean) => void = () => {};
let setPayer: (payer: string) => void = () => {};
let setPreparedAt: (at: number) => void = () => {};
function page({ createElement, useState }: ReactPorts) {
  const [busy, change] = useState(false);
  setBusy = change;
  const [payer, changePayer] = useState(wallet.payer);
  setPayer = changePayer;
  const [preparedAt, changePreparedAt] = useState(0);
  setPreparedAt = changePreparedAt;
  const { shown, loading } = useChatFunding({
    active: true,
    payer,
    offerId: 'offer',
    busy,
    preparedAt,
  });
  return createElement(
    'main',
    null,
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
  );
}

async function openOne() {
  wallet.channels = [channel(true)];
  setBusy(true);
  await sleep(SETTLE_MS);
}

const cases: Record<string, () => Promise<void>> = {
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
    wallet.channels = [channel(false), channel(false)];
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
    reads = 0;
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
    lists = 0;
    setPreparedAt(Date.now() - CHANNEL_ROWS.preparedWatchMs + SETTLE_MS / 2);
    await sleep(SETTLE_MS);
    watched = lists;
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
  [MONEY_CASE.OPENING_LONG]: async () => {
    await openOne();
    await sleep(MONEY_PAGE.OPENING_LIMIT_MS + SETTLE_MS);
  },
  [MONEY_CASE.OPENING_AFTER_IDLE]: async () => {
    await sleep(MONEY_PAGE.OPENING_LIMIT_MS);
    wallet.atomic = '1000000';
    wallet.chainAtomic = '1000000';
    await openOne();
  },
  [MONEY_CASE.OPENING_RENEWED]: async () => {
    await sleep(MONEY_PAGE.OPENING_LIMIT_MS);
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
    wallet.channels = [channel(false, '1000000'), channel(true)];
    setBusy(true);
    await sleep(SETTLE_MS);
  },
  [MONEY_CASE.OPENING_OTHER_WALLET]: async () => {
    await openOne();
    wallet.payer = OTHER_PAYER;
    wallet.atomic = '2000000';
    wallet.chainAtomic = '3000000';
    setPayer(OTHER_PAYER);
    await sleep(2 * SETTLE_MS);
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

function text(id: string) {
  const section = document.getElementById(id);
  if (!section) return '';
  const walker = document.createTreeWalker(section, NodeFilter.SHOW_TEXT);
  let words = '';
  while (walker.nextNode()) words += ' ' + (walker.currentNode.nodeValue ?? '');
  return words.replace(/\s+/g, ' ').trim();
}

export async function startMoneyPage(react: ReactPorts) {
  const name = location.hash.slice(1);
  const outage = name === MONEY_CASE.OUTAGE;
  const slowStart = name === MONEY_CASE.SLOW_START;
  if (outage) wallet.atomic = null;
  if (slowStart) wallet.readMs = SETTLE_MS;
  installHost();
  const root = document.createElement('div');
  root.id = 'root';
  document.body.append(root);
  const frames: string[] = [];
  const chain: string[] = [];
  const note = () => {
    const frame = text('bar') + MONEY_PAGE.SEPARATOR + text('chat');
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
  const settledLists = lists;
  await sleep(LONG_TIMER_MS / 4);
  output.textContent = JSON.stringify({
    frames,
    chain,
    delays,
    reads,
    watched,
    listsAfter: lists - settledLists,
  });
  document.body.append(output);
  document.documentElement.dataset.probePassed = 'done';
}
