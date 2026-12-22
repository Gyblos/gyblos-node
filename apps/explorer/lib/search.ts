import { figureText } from '../components/board/figure-text';
import { addressLookup } from './address-lookup';
import {
  CHAIN_TX_LABELS,
  operationHref,
  sharedAmount,
  type ChainTx,
  type ListedOwner,
} from './chain-txs-shape';
import { addressHref, channelHref } from './config';
import { NODE_STATE, TX_TEXT } from './constants';
import type { DiscoverySnapshot } from './discovery';
import { short, usdc } from './format';
import { modelView, type ModelView } from './model-catalog';
import { modelPrices } from './model-table';
import { modelHref, offersByModel } from './offers';
import { sellerDisplayName, sellerHref } from './seller-identity';
import { SELLER_STATUS_LABELS } from './seller-profile';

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

function priceDetail({ input, output, above }: ReturnType<typeof modelPrices>) {
  const text = (value: number | null, from = false) =>
    `${from && value ? 'from ' : ''}${figureText(value, 'price')}`;
  return input === 0 && output === 0
    ? text(0)
    : `${text(input, above.input)} in, ${text(output, above.output)} out`;
}

function modelItems(snapshot: Snapshot, query: string): SearchItem[] {
  return [...offersByModel(snapshot.sellers).values()]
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
    .map(({ offer, view }) => ({
      title: offer.modelId,
      detail: priceDetail(modelPrices(offer)),
      href: modelHref(offer),
      code: false,
      mark: { type: 'model', modelId: offer.modelId, family: view.family },
    }));
}

function sellerItems(snapshot: Snapshot, query: string): SearchItem[] {
  const nodes = snapshot.network?.nodes ?? [];
  const models = new Map(
    snapshot.sellers.map(({ nodeId, models: offers }) => [
      nodeId,
      offers.map((offer) => offer.modelId),
    ]),
  );
  const byNode = new Map(nodes.map((node) => [node.nodeId, node]));
  const gone = query
    ? nodes.filter(
        ({ nodeId, state }) =>
          state !== NODE_STATE.online && !models.has(nodeId),
      )
    : [];
  return [...models.keys(), ...gone.map(({ nodeId }) => nodeId)]
    .filter((nodeId) => {
      const node = byNode.get(nodeId);
      return matches(
        query,
        nodeId,
        node?.github?.account,
        sellerDisplayName(node?.name ?? null),
        ...(models.get(nodeId) ?? []),
      );
    })
    .map((nodeId) => ({
      title: searchText(nodeId),
      detail:
        models.get(nodeId)?.join(', ') ??
        SELLER_STATUS_LABELS[byNode.get(nodeId)?.state ?? NODE_STATE.offline],
      href: sellerHref(nodeId),
      code: true,
      mark: { type: 'seller', nodeId },
    }));
}

function walletItems(snapshot: Snapshot, query: string): SearchItem[] {
  const sellers = new Map<string, string[]>();
  for (const { owner, nodeId } of query ? snapshot.sellers : [])
    if (matches(query, owner))
      sellers.set(owner, [...(sellers.get(owner) ?? []), nodeId]);
  return [...sellers].map(([owner, [nodeId = '', ...others]]) => ({
    title: searchText(owner),
    detail: others.length
      ? `Wallet of ${others.length + 1} sellers`
      : `Wallet of seller ${short(nodeId)}`,
    href: addressHref(owner),
    code: true,
    mark: { type: 'address' },
  }));
}

export function searchSellers(snapshot: Snapshot, text: string): SearchGroup[] {
  const query = text.trim().toLowerCase();
  return [
    ...group('Models', modelItems(snapshot, query)),
    ...group('Sellers', sellerItems(snapshot, query)),
    ...group('Addresses', walletItems(snapshot, query)),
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
            sharedAmount(tx) ? TX_TEXT.several : tx.amount && usdc(tx.amount),
          ]
            .filter(Boolean)
            .join(', '),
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
