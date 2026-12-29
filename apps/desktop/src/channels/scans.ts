import type { WalletChannels } from '@gyblos/node/buyer-channels';
import { BUYER_CHANNEL_STATES } from '@gyblos/node/constants';

import type { DesktopChannel } from '../channels-model';
import { WALLET_SCAN } from './constants';

export type JournalRow = Pick<
  DesktopChannel,
  'channelId' | 'state' | 'depositAtomic' | 'depositPending' | 'refundSettled'
>;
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
  return async (rows: readonly JournalRow[], shown?: string | null) => {
    const journal = journalKey(options.wallet(), rows);
    if (shown === undefined) {
      due = true;
      return last?.journal === journal ? last.found : null;
    }
    while (running) await running;
    const opening = rows.some(isOpening);
    const now = { journal, shown, opening, at: options.now() };
    if (due || !last || !current(last, now)) {
      due = false;
      running = scan(journal, shown).finally(() => (running = undefined));
      await running;
    }
    return last?.found ?? null;
  };
}
