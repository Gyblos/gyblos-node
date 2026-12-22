import type { NextRequest } from 'next/server';

import { CHAIN_TX_LABELS, operationHref } from '../../lib/chain-txs-shape';
import { getChainTxs } from '../../lib/chain-txs';
import { explorerTxUrl, type ExplorerNetwork } from '../../lib/config';
import { SEARCH } from '../../lib/constants';
import { getDiscovery } from '../../lib/discovery-render';
import { usdc } from '../../lib/format';
import { requestNetwork } from '../../lib/request-network';
import {
  isAddressPart,
  searchLinks,
  searchSellers,
  searchText,
  SEARCH_LIMIT,
  type SearchGroup,
} from '../../lib/search';

async function searchTransactions(
  query: string,
  network: ExplorerNetwork,
): Promise<SearchGroup[]> {
  if (!isAddressPart(query)) return [];
  const { transactions } = await getChainTxs(
    null,
    null,
    SEARCH.recentTransactions,
    network,
  );
  const text = query.toLowerCase();
  const found = transactions.filter(
    (tx) =>
      tx.signature.toLowerCase().includes(text) ||
      tx.channel.toLowerCase().includes(text),
  );
  return found.length
    ? [
        {
          title: 'Transactions',
          items: found.slice(0, SEARCH_LIMIT).map((tx) => ({
            title: searchText(tx.signature),
            detail: [
              CHAIN_TX_LABELS[tx.kind],
              ...(tx.amount ? [usdc(tx.amount)] : []),
            ].join(', '),
            href: operationHref(tx),
            code: true,
            mark: { type: 'transaction' },
          })),
        },
      ]
    : [];
}

export async function GET(request: NextRequest) {
  const query = (request.nextUrl.searchParams.get(SEARCH.param) ?? '')
    .trim()
    .slice(0, SEARCH.maxLength);
  const { network } = await requestNetwork();
  const [snapshot, transactions] = await Promise.all([
    getDiscovery(),
    searchTransactions(query, network),
  ]);
  const known = [...searchSellers(snapshot, query), ...transactions];
  const titles = new Set(known.map((group) => group.title));
  const links = searchLinks(query, (signature) =>
    explorerTxUrl(signature, network),
  );
  return Response.json(
    { groups: [...known, ...links.filter(({ title }) => !titles.has(title))] },
    { headers: { 'cache-control': 'no-store' } },
  );
}
