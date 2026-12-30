import { MAINNET } from '@gyblos/config/network';
import { CHANNEL_ROWS } from '@gyblos/desktop/channel-rows';
import { channelsAsRead } from '@gyblos/desktop/channels-as-read';
import type { ChannelRead } from '@gyblos/desktop/channels-model';
import { solReads, walletScans } from '@gyblos/desktop/channels-scans';
import type { BuyerFunding } from '@gyblos/desktop/funding-model';
import { SESSION_CODES } from '@gyblos/protocol/payment-session';

import { MONEY_CASE, MONEY_PAGE, wallet } from './desktop-money-case';

export const LONG_TIMER_MS = 1000;
export const SHORT_TIMER_MS = 40;
export const SETTLE_MS = 600;
const WAIT_LIMIT_MS = 10_000;
export const seen = {
  lists: 0,
  scans: 0,
  sols: 0,
  reads: 0,
  watched: 0,
  quiet: 0,
  listed: 0,
  sleptMs: 0,
};

const UNLIMITED = [
  MONEY_CASE.OUTAGE,
  MONEY_CASE.WATCH_RETURN,
  MONEY_CASE.WATCH_OUTAGE,
  MONEY_CASE.WATCH_SLOW_LIST,
  MONEY_CASE.WATCH_SLOW_REFUND,
  MONEY_CASE.ELSEWHERE_BALANCE_BEHIND,
] as const;

export const SPEED = CHANNEL_ROWS.pollMs / SHORT_TIMER_MS;
const asks = () => location.hash.slice(1).startsWith(MONEY_PAGE.ASK);

function shortened(ms: number) {
  if (asks()) return ms / SPEED;
  const limit = MONEY_PAGE.OPENING_LIMIT_MS;
  if (ms === CHANNEL_ROWS.unseenRefundMs) return limit;
  const early = CHANNEL_ROWS.openingTotalMs - ms;
  const name = location.hash.slice(1);
  return early < limit && !UNLIMITED.some((other) => other === name)
    ? limit - early
    : SHORT_TIMER_MS;
}

let underlying: Promise<string | null> | undefined;
function walletRead() {
  seen.reads++;
  underlying ??= (async () => {
    const { atomic, readMs } = wallet;
    await sleep(readMs);
    underlying = undefined;
    return atomic;
  })();
  return underlying;
}
export const delays: number[] = [];
const nativeNow = Date.now.bind(Date);
const nativeTimeout = window.setTimeout.bind(window);
const nativeInterval = window.setInterval.bind(window);
export const sleep = (ms: number) =>
  new Promise<void>((resolve) => void nativeTimeout(resolve, ms));

export async function until(done: () => boolean) {
  const limit = performance.now() + WAIT_LIMIT_MS;
  while (!done() && performance.now() < limit) await sleep(SHORT_TIMER_MS);
}

const scans = walletScans({
  now: () => performance.now() * SPEED,
  wallet: () => wallet.payer,
  scan: async () => {
    seen.scans++;
    const { payer, onChain = [] } = wallet;
    const balanceAtomic = wallet.atomic ?? wallet.chainAtomic;
    const returned = wallet.channels
      .filter(
        (row) =>
          !row.depositPending &&
          !onChain.some((held) => held.channelId === row.channelId),
      )
      .map((row) => row.channelId);
    await sleep(wallet.listMs);
    if (wallet.scanFails) return null;
    return { wallet: { payer, balanceAtomic }, channels: onChain, returned };
  },
});

const sol = solReads({
  wallet: () => wallet.payer,
  read: async () => {
    seen.sols++;
    return null;
  },
});

async function listOnChain(asked: ChannelRead) {
  const solLamports = await sol(asked.scan);
  const { found, reused } = await scans(wallet.channels, asked);
  const channels = [...wallet.channels];
  const read = found && channelsAsRead(channels, found);
  return {
    channels,
    solLamports,
    ...(read && { ...read, wallet: found.wallet }),
    ...(reused && { reused }),
  };
}

export function installHost() {
  Date.now = () => nativeNow() + seen.sleptMs;
  Object.assign(window, {
    setTimeout: (run: () => void, ms = 0) => {
      if (ms < LONG_TIMER_MS) return nativeTimeout(run, ms);
      return nativeTimeout(() => {
        delays.push(ms);
        run();
      }, shortened(ms));
    },
    setInterval: (run: () => void, ms = 0) =>
      nativeInterval(
        run,
        ms < LONG_TIMER_MS ? ms : asks() ? ms / SPEED : SHORT_TIMER_MS,
      ),
    desktopFunding: {
      balance: async (offerId?: string): Promise<BuyerFunding | null> => {
        const silent =
          wallet.silent ||
          wallet.misses > 0 ||
          (wallet.sellerSilent && offerId !== undefined);
        if (wallet.misses > 0) wallet.misses--;
        const atomic = await walletRead();
        wallet.listsFail = false;
        if (silent) return null;
        return {
          network: MAINNET,
          payer: wallet.payer,
          balanceAtomic: atomic,
          faucetAvailable: false,
          channelRemainingAtomic: null,
          ...(wallet.sellerBlocked && { channelBlocker: SESSION_CODES.CLOSED }),
          ...(atomic === null && { lastBalanceAtomic: '2000000' }),
        };
      },
    },
    desktopChannels: {
      list: async (asked: ChannelRead) => {
        seen.lists++;
        if (wallet.onChain) return listOnChain(asked);
        const channels = [...wallet.channels];
        const { elsewhere } = wallet;
        const searched =
          !!elsewhere?.length || wallet.searchedAtomic !== undefined;
        const { payer } = wallet;
        const balanceAtomic =
          wallet.searchedAtomic ?? wallet.atomic ?? wallet.chainAtomic;
        await sleep(wallet.listMs);
        if (wallet.listsFail) return null;
        return {
          channels,
          solLamports: null,
          ...(elsewhere && {
            elsewhere,
            wallet: searched ? { payer, balanceAtomic } : null,
          }),
        };
      },
    },
  });
}

export function text(id: string) {
  const section = document.getElementById(id);
  if (!section) return '';
  const walker = document.createTreeWalker(section, NodeFilter.SHOW_TEXT);
  let words = '';
  while (walker.nextNode()) words += ' ' + (walker.currentNode.nodeValue ?? '');
  return words.replace(/\s+/g, ' ').trim();
}
