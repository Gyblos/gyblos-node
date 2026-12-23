import assert from 'node:assert/strict';
import test from 'node:test';

import { sellerOwners, type ChainTx } from '@gyblos/explorer/chain-txs-shape';
import {
  isAddressPart,
  SEARCH_LIMIT,
  searchLinks,
  searchSellers,
  searchTransactions,
} from '@gyblos/explorer/search';

const NODE = 'a1'.repeat(32);
const OTHER = 'b2'.repeat(32);
const OWNER = 'So11111111111111111111111111111111111111112';
const OWNER_B = 'EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v';
const price = { inputAtomicPerMtok: '50000', outputAtomicPerMtok: '200000' };
const offer = (modelId: string) => ({
  modelId,
  variant: null,
  quantization: null,
  contextTokens: 8192,
  pricing: price,
});
const snapshot = {
  models: {},
  network: null,
  sellers: [
    { nodeId: NODE, owner: OWNER, models: [offer('qwen3-8b')], uptime: null },
    { nodeId: OTHER, owner: OWNER_B, models: [offer('kimi-k3')], uptime: null },
  ],
};
const titles = (query: string) =>
  searchSellers(snapshot, query).map((group) => [
    group.title,
    group.items.map((item) => item.title),
  ]);

void test('an empty search lists the models and the sellers online', () => {
  assert.deepEqual(titles(''), [
    ['Models', ['kimi-k3', 'qwen3-8b']],
    ['Sellers', ['a1a1a1a1…a1a1a1', 'b2b2b2b2…b2b2b2']],
  ]);
});

void test('a search matches models, node IDs, offered models and owner addresses', () => {
  assert.deepEqual(titles('KIMI'), [
    ['Models', ['kimi-k3']],
    ['Sellers', ['b2b2b2b2…b2b2b2']],
  ]);
  assert.deepEqual(titles('epjfw'), [['Addresses', ['EPjFWdd5…yTDt1v']]]);
  assert.deepEqual(titles('zzz'), []);
});

const txUrl = (signature: string) => `https://solana.example/tx/${signature}`;
void test('a complete address or signature always leads somewhere', () => {
  const [address] = searchLinks(OWNER, txUrl);
  assert.equal(address?.items[0]?.href, `/addresses/${OWNER}`);
  const signature = '5'.repeat(88);
  const [transaction] = searchLinks(signature, txUrl);
  assert.equal(
    transaction?.items[0]?.href,
    `https://solana.example/tx/${signature}`,
  );
  assert.deepEqual(searchLinks('qwen', txUrl), []);
});

void test('only text that can be part of an address asks for transactions', () => {
  assert.equal(isAddressPart('33aAs3'), true);
  assert.equal(isAddressPart('33'), false);
  assert.equal(isAddressPart('kimi-k3'), false);
  assert.equal(isAddressPart('0OIl'), false);
});

const CHANNEL = 'CQ3znZDWsSH6unNaov2aizowCueQPFozRUyRrMuyuJde';
const PAID = '33aAs3jXyxesWKUQjDYEPLuuczff8Wg3T4bvcEBayuYw';
const tx = (extra: Partial<ChainTx>): ChainTx => ({
  signature: '4'.repeat(87),
  instructionIndex: 0,
  slot: 9,
  blockTime: null,
  kind: 'open',
  channel: CHANNEL,
  recipients: [OWNER],
  amount: 1_000_000n,
  split: null,
  batched: false,
  ...extra,
});

void test('a search by channel lists the channel once, then its transactions', () => {
  const transactions = [
    tx({ kind: 'settle_and_seal', amount: 222n }),
    tx({ signature: '3'.repeat(87) }),
    tx({ channel: PAID, recipients: [OWNER_B] }),
    tx({ channel: '1'.repeat(43), recipients: [] }),
  ];
  const owners = sellerOwners(snapshot.sellers);
  const found = (query: string) =>
    searchTransactions(transactions, owners, query).map(({ title, items }) => [
      title,
      items.map(({ detail, href }) => [detail, href]),
    ]);
  assert.deepEqual(found('cq3zn'), [
    ['Channels', [['Seller a1a1…a1a1', `/channels/${CHANNEL}`]]],
    [
      'Transactions',
      [
        ['Settled, $0.000222', `/transactions/9-${'4'.repeat(87)}-0`],
        ['Deposit, $1.000000', `/transactions/9-${'3'.repeat(87)}-0`],
      ],
    ],
  ]);
  assert.deepEqual(found('3333')[0]?.[0], 'Transactions');
  assert.deepEqual(found('1111')[0]?.[1], [
    ['Payment channel', `/channels/${'1'.repeat(43)}`],
  ]);
  assert.deepEqual(found('zzzz'), []);
});

void test('a payout shared by several channels is found without its amount', () => {
  const split = {
    paidOut: 3_840_096n,
    gyblosFees: 0n,
    programTreasury: 0n,
    refunded: 0n,
    channels: 2,
    unclassified: 0n,
  };
  const payout = tx({ kind: 'distribute', amount: 3_840_096n, split });
  const details = (channels: number) =>
    searchTransactions(
      [{ ...payout, split: { ...split, channels } }],
      new Map(),
      CHANNEL,
    )[1]?.items.map(({ detail }) => detail);
  assert.deepEqual(details(1), ['Paid out, $3.840096']);
  assert.deepEqual(details(2), ['Paid out, Several channels']);
});

void test('two sellers with one owner address give one result', () => {
  const shared = {
    ...snapshot,
    sellers: snapshot.sellers.map((seller) => ({ ...seller, owner: OWNER })),
  };
  const [addresses] = searchSellers(shared, OWNER);
  assert.deepEqual(
    addresses?.items.map(({ href, detail }) => [href, detail]),
    [[`/addresses/${OWNER}`, 'Wallet of 2 sellers']],
  );
});

void test('a seller that is not online is found by its node ID or its GitHub account', () => {
  const gone = 'c3'.repeat(32);
  const network = {
    counts: { total: 1, online: 0, offline: 1, unpublished: 0 },
    truncated: false,
    generatedAt: 0,
    nodes: [
      {
        nodeId: gone,
        state: 'offline' as const,
        firstSeenAt: 1,
        lastSeenAt: 2,
        models: [],
        name: null,
        github: { account: 'octo-seller', gist: 'g' },
      },
    ],
  };
  for (const query of [gone, 'octo-sel'])
    assert.deepEqual(
      searchSellers({ ...snapshot, network }, query).map((group) => [
        group.title,
        group.items.map(({ href, detail }) => [href, detail]),
      ]),
      [['Sellers', [[`/sellers/${gone}`, 'Offline']]]],
    );
  assert.equal(
    searchSellers({ ...snapshot, network }, '')
      .flatMap((group) => group.items)
      .some((item) => item.href.includes(gone)),
    false,
  );
});

void test("a model's price does not depend on the order of its sellers", () => {
  const costly = {
    ...offer('kimi-k3'),
    pricing: { inputAtomicPerMtok: '900000', outputAtomicPerMtok: '900000' },
  };
  const sellers = [
    { ...snapshot.sellers[0]!, models: [costly] },
    snapshot.sellers[1]!,
  ];
  const detail = (list: typeof sellers) =>
    searchSellers({ ...snapshot, sellers: list }, 'kimi')[0]?.items[0]?.detail;
  assert.equal(detail(sellers), 'from $0.0500 in, from $0.2000 out');
  assert.equal(detail([...sellers].reverse()), detail(sellers));
  const gift = {
    ...costly,
    pricing: { ...costly.pricing, inputAtomicPerMtok: '0' },
  };
  assert.equal(
    detail([{ ...snapshot.sellers[0]!, models: [gift] }, snapshot.sellers[1]!]),
    'Free in, from $0.2000 out',
  );
});

void test('each group is bounded', () => {
  const many = {
    ...snapshot,
    sellers: Array.from({ length: 9 }, (_, index) => ({
      ...snapshot.sellers[0]!,
      nodeId: String(index).repeat(64),
      models: [offer(`model-${index}`)],
    })),
  };
  for (const group of searchSellers(many, ''))
    assert.equal(group.items.length, SEARCH_LIMIT);
});
