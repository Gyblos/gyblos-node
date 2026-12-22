import { cache } from 'react';

import type { Figure } from '../components/board/constants';
import { getChainTxs } from './chain-txs';
import type { ChainTx } from './chain-txs-shape';
import type { ExplorerNetwork } from './config';
import { CHAIN_TXS } from './constants';
import { countFigure, usdcFigure } from './figures';
import type { RangeDays } from './range';
import { requestNetwork } from './request-network';
import { requestWindow } from './request-window';

type Paying = Pick<
  ChainTx,
  'kind' | 'blockTime' | 'recipients' | 'amount' | 'split' | 'batched'
>;

export function sumReceived(transactions: readonly Paying[], start: number) {
  const totals = new Map<string, bigint>();
  let exact = true;
  for (const tx of transactions) {
    if (tx.kind !== 'distribute' || (tx.blockTime ?? 0) < start) continue;
    const owner = tx.recipients[0];
    const shared = tx.batched || (tx.split?.channels ?? 1) > 1;
    if (!owner || shared || tx.amount === null) exact = false;
    else totals.set(owner, (totals.get(owner) ?? 0n) + tx.amount);
  }
  return { totals, exact };
}

export async function readTransactionsSince(
  recipient: string | null,
  start: number,
  network: ExplorerNetwork,
) {
  const found: ChainTx[] = [];
  let before: string | null = null;
  let treasury = '';
  for (let page = 0; page < CHAIN_TXS.sumPages; page++) {
    const batch = await getChainTxs(
      before,
      recipient,
      CHAIN_TXS.sumRows,
      network,
    );
    if (batch.error)
      return { transactions: found, treasury, complete: false, error: true };
    treasury = batch.treasury;
    found.push(...batch.transactions);
    before = batch.next;
    const oldest = found.at(-1)?.blockTime ?? Infinity;
    if (!before || oldest < start)
      return {
        transactions: found.filter((tx) => (tx.blockTime ?? 0) >= start),
        treasury,
        complete: true,
        error: false,
      };
  }
  return { transactions: found, treasury, complete: false, error: false };
}

export interface Received {
  totals: ReadonlyMap<string, bigint>;
  exact: boolean;
  error: boolean;
}

export const readReceived = cache(
  async (days: RangeDays, recipient: string | null = null) => {
    const [{ window }, { network }] = await Promise.all([
      requestWindow(days),
      requestNetwork(),
    ]);
    const read = await readTransactionsSince(recipient, window.start, network);
    const { totals, exact } = sumReceived(read.transactions, window.start);
    return { ...read, totals, exact: exact && read.complete };
  },
);

export function receivedFigure(
  received: Received,
  owner: string | null,
): Figure | null {
  const total = owner ? received.totals.get(owner) : undefined;
  if (!owner || received.error || (!received.exact && !total)) return null;
  const figure = usdcFigure(total ?? 0n);
  return figure && !received.exact ? { ...figure, prefix: '≥ ' } : figure;
}

export function payoutsFigure(
  read: {
    transactions: readonly Pick<ChainTx, 'kind' | 'recipients'>[];
    complete: boolean;
    error: boolean;
  },
  owner: string,
): Figure | null {
  const { length } = read.transactions.filter(
    (tx) => tx.kind === 'distribute' && tx.recipients[0] === owner,
  );
  if (read.error || (!read.complete && !length)) return null;
  const figure = countFigure(length);
  return figure && !read.complete ? { ...figure, prefix: '≥ ' } : figure;
}
