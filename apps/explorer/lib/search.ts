import { addressLookup } from './address-lookup';
import {
  CHAIN_TX_LABELS,
  operationHref,
  type ChainTx,
  type ListedOwner,
} from './chain-txs-shape';
import { addressHref, channelHref } from './config';
import type { DiscoverySnapshot } from './discovery';
import { pricePerMtok, short, usdc } from './format';
import { modelView, type ModelView } from './model-catalog';
import { modelHref, modelKey } from './offers';
import { sellerDisplayName, sellerHref } from './seller-identity';

export const SEARCH_LIMIT = 5;
const EDGE = { head: 8, tail: 6 } as const;
const ADDRESS_PART = /^[1-9A-HJ-NP-Za-km-z]{3,88}$/;
const SIGNATURE = /^[1-9A-HJ-NP-Za-km-z]{86,88}$/;

export type SearchMark =
  | { type: 'seller'; nodeId: string }
  | { type: 'model'; modelId: string; family: ModelView['family'] }
  | { type: 'address' }
  | { type: 'channel' }
  | { type: 'transaction' };
export interface SearchItem {
  title: string;
  detail: string;
  href: string;
  code: boolean;
  mark: SearchMark;
}
export interface SearchGroup {
  title: string;
  items: SearchItem[];
}

export const searchText = (value: string) => short(value, EDGE.head, EDGE.tail);
export const isAddressPart = (query: string) => ADDRESS_PART.test(query);

const group = (title: string, items: SearchItem[]): SearchGroup[] =>
  items.length ? [{ title, items: items.slice(0, SEARCH_LIMIT) }] : [];
const matches = (query: string, ...fields: (string | null | undefined)[]) =>
  fields.some((field) => field?.toLowerCase().includes(query));

type Snapshot = Pick<DiscoverySnapshot, 'models' | 'network' | 'sellers'>;

function modelItems(snapshot: Snapshot, query: string): SearchItem[] {
  const offers = new Map(
    snapshot.sellers
      .flatMap((seller) => seller.models)
      .map((offer) => [modelKey(offer), offer]),
  );
  return [...offers.values()]
    .map((offer) => ({
      offer,
      view: modelView(snapshot.models, offer.modelId),
    }))
    .filter(({ offer, view }) =>
      matches(query, offer.modelId, view.lab, view.familyName),
    )
    .sort((left, right) =>
      left.offer.modelId.localeCompare(right.offer.modelId),
    )
    .map(({ offer, view }) => {
      const input = pricePerMtok(offer.pricing.inputAtomicPerMtok);
      const output = pricePerMtok(offer.pricing.outputAtomicPerMtok);
      return {
        title: offer.modelId,
        detail: input === output ? input : `${input} in, ${output} out`,
        href: modelHref(offer),
        code: false,
        mark: {
          type: 'model',
          modelId: offer.modelId,
          family: view.family,
        } as const,
      };
    });
}

export function searchSellers(snapshot: Snapshot, text: string): SearchGroup[] {
  const query = text.trim().toLowerCase();
  const nodes = new Map(
    snapshot.network?.nodes.map((node) => [node.nodeId, node]),
  );
  const sellers = snapshot.sellers.filter((seller) => {
    const node = nodes.get(seller.nodeId);
    return matches(
      query,
      seller.nodeId,
      node?.github?.account,
      sellerDisplayName(node?.name ?? null),
      ...seller.models.map((offer) => offer.modelId),
    );
  });
  const wallets = query
    ? snapshot.sellers.filter((seller) => matches(query, seller.owner))
    : [];
  return [
    ...group('Models', modelItems(snapshot, query)),
    ...group(
      'Sellers',
      sellers.map((seller) => ({
        title: searchText(seller.nodeId),
        detail: seller.models.map((offer) => offer.modelId).join(', '),
        href: sellerHref(seller.nodeId),
        code: true,
        mark: { type: 'seller', nodeId: seller.nodeId },
      })),
    ),
    ...group(
      'Addresses',
      wallets.map((seller) => ({
        title: searchText(seller.owner),
        detail: `Wallet of seller ${short(seller.nodeId)}`,
        href: addressHref(seller.owner),
        code: true,
        mark: { type: 'address' },
      })),
    ),
  ];
}

export function searchTransactions(
  transactions: readonly ChainTx[],
  owners: ReadonlyMap<string, ListedOwner>,
  text: string,
): SearchGroup[] {
  const query = text.trim().toLowerCase();
  const channels = new Map(
    transactions
      .filter(({ channel }) => matches(query, channel))
      .map(({ channel, recipients }) => [channel, recipients[0] ?? '']),
  );
  return [
    ...group(
      'Channels',
      [...channels].map(([channel, owner]) => {
        const seller = owners.get(owner);
        return {
          title: searchText(channel),
          detail: seller ? `Seller ${short(seller.nodeId)}` : 'Payment channel',
          href: channelHref(channel),
          code: true,
          mark: { type: 'channel' },
        };
      }),
    ),
    ...group(
      'Transactions',
      transactions
        .filter(({ signature, channel }) => matches(query, signature, channel))
        .map((tx) => ({
          title: searchText(tx.signature),
          detail: [
            CHAIN_TX_LABELS[tx.kind],
            ...(tx.amount ? [usdc(tx.amount)] : []),
          ].join(', '),
          href: operationHref(tx),
          code: true,
          mark: { type: 'transaction' },
        })),
    ),
  ];
}

export function searchLinks(
  text: string,
  txUrl: (signature: string) => string,
): SearchGroup[] {
  const query = text.trim();
  const address = addressLookup(query);
  if (address)
    return group('Addresses', [
      {
        title: searchText(address),
        detail: 'Open this address',
        href: addressHref(address),
        code: true,
        mark: { type: 'address' },
      },
    ]);
  return SIGNATURE.test(query)
    ? group('Transactions', [
        {
          title: searchText(query),
          detail: 'Open in Solana Explorer',
          href: txUrl(query),
          code: true,
          mark: { type: 'transaction' },
        },
      ])
    : [];
}
