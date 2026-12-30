import type { WalletChannels } from '@gyblos/node/buyer-channels';
import { BUYER_CHANNEL_STATES } from '@gyblos/node/constants';

import {
  CHANNEL_SCAN,
  type ChannelRead,
  type ChannelScan,
  type DesktopChannel,
} from '../channels-model';
import { WALLET_SCAN } from './constants';

export type JournalRow = Pick<
  DesktopChannel,
  'channelId' | 'state' | 'depositAtomic' | 'depositPending' | 'refundSettled'
>;
export interface WalletReading {
  found: WalletChannels | null;
  reused: boolean;
}
interface Scan {
  found: WalletChannels | null;
  journal: string;
  shown: string | null;
  at: number;
  misses: number;
}

const journalKey = (wallet: string, rows: readonly JournalRow[]) =>
  rows
    .filter((row) => !row.depositPending)
    .map((row) =>
      [
        row.channelId,
        row.depositAtomic,
        row.refundSettled || row.state === BUYER_CHANNEL_STATES.CLOSED,
      ].join(':'),
    )
    .concat(wallet)
    .sort()
    .join(' ');

const isOpening = (row: JournalRow) =>
  row.depositPending &&
  !row.refundSettled &&
  row.state !== BUYER_CHANNEL_STATES.CLOSED;

const beside = (found: WalletChannels | null, shown: string | null) =>
  !!found &&
  (shown === null || !found.wallet || found.wallet.balanceAtomic === shown);

function current(
  { found, journal, shown, at, misses }: Scan,
  now: { journal: string; shown: string | null; opening: boolean; at: number },
) {
  if (journal !== now.journal) return false;
  const matches = beside(found, now.shown);
  if (!matches && shown !== now.shown) return false;
  if (matches && now.opening) return true;
  const limit = matches
    ? WALLET_SCAN.maxAgeMs
    : Math.min(WALLET_SCAN.maxAgeMs, WALLET_SCAN.retryMs * 2 ** misses);
  const age = now.at - at;
  return age >= 0 && age < limit;
}

const isNewBalance = ({ found, shown: last }: Scan, shown: string | null) =>
  shown !== null && shown !== last && !beside(found, shown);

export function solReads(options: {
  read(): Promise<string | null>;
  wallet(): string;
}) {
  let last: { wallet: string; lamports: string | null } | undefined;
  return async (scan: ChannelScan) => {
    const wallet = options.wallet();
    if (scan !== CHANNEL_SCAN.USUAL && scan !== CHANNEL_SCAN.FRESH)
      return last?.wallet === wallet ? last.lamports : null;
    const lamports = await options.read();
    last = { wallet, lamports };
    return lamports;
  };
}

export function walletScans(options: {
  scan(): Promise<WalletChannels | null>;
  now(): number;
  wallet(): string;
}) {
  let last: Scan | undefined;
  let due = false;
  let running: Promise<void> | undefined;
  async function scan(journal: string, shown: string | null) {
    const at = options.now();
    const found = await options.scan().catch(() => null);
    const missed = last && !beside(last.found, last.shown);
    const misses = missed && last ? last.misses + 1 : 0;
    last = { found, journal, shown, at, misses };
  }
  function wanted(
    ask: ChannelScan,
    now: Parameters<typeof current>[1],
    fresh: boolean,
  ) {
    if (!last) return true;
    if (ask === CHANNEL_SCAN.CHANGED)
      return (
        isNewBalance(last, now.shown) ||
        (!beside(last.found, now.shown) && !current(last, now))
      );
    return due || fresh || !current(last, now);
  }
  return async (
    rows: readonly JournalRow[],
    { scan: ask, shown }: ChannelRead,
  ): Promise<WalletReading> => {
    if (ask === CHANNEL_SCAN.JOURNAL) return { found: null, reused: true };
    const journal = journalKey(options.wallet(), rows);
    const lastFound = () => (last?.journal === journal ? last.found : null);
    if (ask === CHANNEL_SCAN.REUSE) {
      due = true;
      return { found: lastFound(), reused: true };
    }
    const fresh = ask === CHANNEL_SCAN.FRESH && !running;
    while (running) await running;
    const opening = rows.some(isOpening);
    const now = { journal, shown, opening, at: options.now() };
    const scans = wanted(ask, now, fresh);
    if (ask === CHANNEL_SCAN.CHANGED) due = true;
    else if (scans) due = false;
    if (scans) {
      running = scan(journal, shown).finally(() => (running = undefined));
      await running;
    }
    return { found: lastFound(), reused: !scans };
  };
}
