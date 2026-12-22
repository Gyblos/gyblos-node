import type { NextRequest } from 'next/server';

import { addressLookup } from '../../lib/address-lookup';
import { getChainTxs } from '../../lib/chain-txs';
import { sellerOwners } from '../../lib/chain-txs-shape';
import { explorerTxUrl, type ExplorerNetwork } from '../../lib/config';
import { SEARCH } from '../../lib/constants';
import { getDiscovery } from '../../lib/discovery-render';
import { requestNetwork } from '../../lib/request-network';
import {
  isAddressPart,
  searchLinks,
  searchSellers,
  searchTransactions,
} from '../../lib/search';

async function readTransactions(query: string, network: ExplorerNetwork) {
  if (!isAddressPart(query)) return [];
  const { transactions } = await getChainTxs(
    { channel: addressLookup(query), limit: SEARCH.recentTransactions },
    network,
  );
  return transactions;
}

export async function GET(request: NextRequest) {
  const query = (request.nextUrl.searchParams.get(SEARCH.param) ?? '')
    .trim()
    .slice(0, SEARCH.maxLength);
  const { network } = await requestNetwork();
  const [snapshot, transactions] = await Promise.all([
    getDiscovery(),
    readTransactions(query, network),
  ]);
  const owners = sellerOwners(snapshot.sellers);
  const known = [
    ...searchSellers(snapshot, query),
    ...searchTransactions(transactions, owners, query),
  ];
  const links = known.length
    ? []
    : searchLinks(query, (signature) => explorerTxUrl(signature, network));
  return Response.json(
    { groups: [...known, ...links] },
    { headers: { 'cache-control': 'no-store' } },
  );
}
