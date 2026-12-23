import { MAINNET } from '@gyblos/config/network';
import { CHANNEL_ROWS } from '@gyblos/desktop/channel-rows';
import type { DesktopChannel } from '@gyblos/desktop/channels-model';
import { ComposerFunding } from '@gyblos/desktop/composer-funding-view';
import type { BuyerFunding } from '@gyblos/desktop/funding-model';
import { StatusBalance } from '@gyblos/desktop/status-balance-view';
import { useChatFunding } from '@gyblos/desktop/use-chat-funding';
import { emptyX402 } from '@gyblos/desktop/x402-model';
import { BUYER_CHANNEL_STATES } from '@gyblos/node/constants';

import { MONEY_CASE, MONEY_PAGE } from './desktop-money-case';

type ReactPorts = {
  createElement(
    type: unknown,
    props: object | null,
    ...rest: unknown[]
  ): unknown;
  useState<T>(initial: T): [T, (next: T) => void];
  createRoot(root: HTMLElement): { render(element: unknown): void };
};

const PAYER = 'BcCTMCyWh1GHxKTfavFh5tTJ1pRNwtkdiRnXH78MDEb';
const OTHER_PAYER = 'So11111111111111111111111111111111111111112';
const LIST_MS = 5;
const READ_MS = 120;
const LONG_TIMER_MS = 1000;
const SHORT_TIMER_MS = 40;
const SETTLE_MS = 600;
const RETRY_MS = 1200;

const channel = (
  depositPending: boolean,
  usedAtomic = depositPending ? '0' : '10000',
): DesktopChannel => ({
  sellerNodeId: 'ab'.repeat(32),
  seller: PAYER,
  channelId: PAYER,
  state: depositPending
    ? BUYER_CHANNEL_STATES.OPENING
    : BUYER_CHANNEL_STATES.OPEN,
  usedAtomic,
  depositAtomic: '1000000',
  depositPending,
  refundSettled: false,
  expiresAt: Number.MAX_SAFE_INTEGER,
  returnsAtomic: null,
  withdrawDelaySeconds: 0,
  legacy: false,
  withdrawRequested: false,
  models: [],
  closedAt: null,
});

const wallet: {
  atomic: string | null;
  silent: boolean;
  channels: DesktopChannel[];
  readMs: number;
  misses: number;
  payer: string;
  listMs: number;
} = {
  atomic: '2000000',
  silent: false,
  channels: [],
  readMs: READ_MS,
  misses: 0,
  payer: PAYER,
  listMs: LIST_MS,
};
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
  new Promise<void>((resolve) => {
    nativeTimeout(resolve, ms);
  });

function installHost() {
  Object.assign(window, {
    setTimeout: (run: () => void, ms = 0) => {
      if (ms < LONG_TIMER_MS) return nativeTimeout(run, ms);
      return nativeTimeout(() => {
        delays.push(ms);
        run();
      }, SHORT_TIMER_MS);
    },
    setInterval: (run: () => void, ms = 0) =>
      nativeInterval(run, ms < LONG_TIMER_MS ? ms : SHORT_TIMER_MS),
    desktopFunding: {
      balance: async (): Promise<BuyerFunding | null> => {
        const silent = wallet.silent || wallet.misses > 0;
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
  [MONEY_CASE.OUTAGE]: async () => {
    await sleep(RETRY_MS);
  },
};

function text(id: string) {
  const section = document.getElementById(id);
  if (!section) return '';
  const walker = document.createTreeWalker(section, NodeFilter.SHOW_TEXT);
  const parts: string[] = [];
  while (walker.nextNode()) parts.push(walker.currentNode.nodeValue ?? '');
  return parts.join(' ').replace(/\s+/g, ' ').trim();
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
  const note = () => {
    const frame = text('bar') + MONEY_PAGE.SEPARATOR + text('chat');
    if (frames.at(-1) !== frame) frames.push(frame);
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
  note();
  await cases[name]?.();
  const output = document.createElement('script');
  output.type = 'application/json';
  output.id = MONEY_PAGE.RESULT_ID;
  const settledLists = lists;
  await sleep(LONG_TIMER_MS / 4);
  output.textContent = JSON.stringify({
    frames,
    delays,
    reads,
    watched,
    listsAfter: lists - settledLists,
  });
  document.body.append(output);
  document.documentElement.dataset.probePassed = 'done';
}
