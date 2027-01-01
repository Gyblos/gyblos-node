import assert from 'node:assert/strict';
import test from 'node:test';

import {
  CHAIN_TX_KINDS,
  CHAIN_TX_LABELS,
  chainTxsQuery,
  chainTxsUrl,
  depositSplit,
  parseChainTxs,
  sellerOwners,
  txAmountText,
  txCursor,
  txRow,
  txTitle,
  type ChainTx,
} from '@gyblos/explorer/chain-txs-shape';
import { CHAIN_TXS, RANGE, TX_TYPE } from '@gyblos/explorer/constants';
import { figureLabel, rateFigure } from '@gyblos/explorer/figures';
import { queryHref, rangeHref, readQuery } from '@gyblos/explorer/paging';
import {
  CHAIN_INSTRUCTIONS,
  CHAIN_TX_PAGE,
} from '@gyblos/metrics-collector/constants';
import { parseChainTxQuery } from '@gyblos/metrics-collector/stats-chain-txs';
import {
  CHAIN_TX_KIND_GROUPS,
  CHAIN_TX_PARAMS,
} from '@gyblos/metrics-collector/stats-chain-txs-constants';

const SIGNATURE =
  '5'.repeat(30) + 'abcdefghijkmnopqrstuvwxyzABCDEFGHJKLMNPQRSTUVWXYZ';
const CURSOR = `140-${SIGNATURE}-1`;
const TREASURY = 'Treasury1111';
const ADDRESS = 'CQ3znZDWsSH6unNaov2aizowCueQPFozRUyRrMuyuJde';
const SELLER = { nodeId: 'a'.repeat(64), owner: 'SellerOwner' };

function answer() {
  return {
    network: 'solana:devnet',
    programId: 'Program1111',
    mint: 'Mint1111',
    treasury: TREASURY,
    transactions: [
      {
        signature: SIGNATURE,
        instructionIndex: 1,
        slot: 140,
        blockTime: Date.UTC(2026, 10, 20, 14, 2, 30),
        kind: 'distribute',
        channel: 'ChannelAddress1111',
        payee: 'FeePayer1111',
        recipients: ['SellerOwner', TREASURY],
        amountAtomic: '1500000',
        split: {
          paidOut: '1500000',
          gyblosFees: '0',
          programTreasury: '0',
          refunded: '0',
          channels: 1,
          unclassified: '0',
        },
      },
      {
        signature: SIGNATURE,
        instructionIndex: 0,
        slot: 140,
        blockTime: null,
        kind: 'seal',
        channel: 'ChannelAddress1111',
        payee: null,
        recipients: [],
        amountAtomic: null,
      },
    ],
    next: CURSOR,
  };
}
const parsed = () => parseChainTxs(answer());
const distribute = (): ChainTx => parsed().transactions[0]!;

void test('the explorer knows exactly the collector instruction kinds and page bounds', () => {
  assert.deepEqual([...CHAIN_TX_KINDS], Object.values(CHAIN_INSTRUCTIONS));
  assert.equal(CHAIN_TXS.param, CHAIN_TX_PAGE.params.BEFORE);
  assert.deepEqual(CHAIN_TX_LABELS, {
    open: 'Deposit',
    top_up: 'Top-up',
    settle: 'Settled',
    settle_and_seal: 'Settled',
    request_close: 'Close requested',
    seal: 'Closed',
    distribute: 'Paid out',
    reclaim: 'Rent returned',
  });
});

void test('the collector query the explorer sends is the canonical one the collector accepts', () => {
  for (const before of [null, CURSOR]) {
    const query = chainTxsQuery({ before });
    const params = new URLSearchParams(query);
    assert.ok(parseChainTxQuery(params), query);
    assert.equal(params.get('limit'), '20');
    assert.equal(params.get('before'), before);
  }
});

void test('the channel, type and time filters are the ones the collector accepts, in its order', () => {
  assert.deepEqual(Object.keys(CHAIN_TX_KIND_GROUPS), [...TX_TYPE.values]);
  assert.deepEqual(
    [CHAIN_TXS.channelParam, CHAIN_TXS.kindParam, CHAIN_TXS.startParam],
    [CHAIN_TX_PARAMS.CHANNEL, CHAIN_TX_PARAMS.KIND, CHAIN_TX_PARAMS.START],
  );
  const start = Date.UTC(2026, 11, 1);
  for (const kind of TX_TYPE.values) {
    const query = chainTxsQuery({
      recipient: ADDRESS,
      channel: ADDRESS,
      kind,
      start,
    });
    const read = parseChainTxQuery(new URLSearchParams(query));
    assert.deepEqual(
      [read?.recipient, read?.channel, read?.kind, read?.start],
      [ADDRESS, ADDRESS, kind, start],
      query,
    );
  }
});

void test('channel transactions are checked at the boundary and amounts stay exact', () => {
  const page = parsed();
  assert.deepEqual(
    [page.programId, page.treasury, page.next],
    ['Program1111', TREASURY, CURSOR],
  );
  assert.deepEqual(page.transactions[0], {
    signature: SIGNATURE,
    instructionIndex: 1,
    slot: 140,
    blockTime: Date.UTC(2026, 10, 20, 14, 2, 30),
    kind: 'distribute',
    channel: 'ChannelAddress1111',
    recipients: ['SellerOwner', TREASURY],
    amount: 1_500_000n,
    split: {
      paidOut: 1_500_000n,
      gyblosFees: 0n,
      programTreasury: 0n,
      refunded: 0n,
      channels: 1,
      unclassified: 0n,
    },
    batched: false,
  });
  assert.equal(page.transactions[1]!.amount, null);
  const withoutPayee = answer();
  Reflect.deleteProperty(withoutPayee.transactions[0]!, 'payee');
  assert.ok(!('payee' in parseChainTxs(withoutPayee).transactions[0]!));
  type Body = ReturnType<typeof answer>;
  const broken = (edit: (body: Body) => void) => {
    const body = answer();
    edit(body);
    return () => parseChainTxs(body);
  };
  for (const edit of [
    (body: Body) => {
      body.transactions[0]!.kind = 'transfer';
    },
    (body: Body) => {
      body.transactions[0]!.amountAtomic = '1.5';
    },
    (body: Body) => {
      Reflect.deleteProperty(body.transactions[0]!, 'signature');
    },
    (body: Body) => {
      Reflect.set(body.transactions[0]!, 'recipients', 'SellerOwner');
    },
    (body: Body) => {
      Reflect.set(body.transactions[0]!, 'slot', '140');
    },
    (body: Body) => {
      body.next = 'not a cursor';
    },
    (body: Body) => {
      Reflect.deleteProperty(body, 'treasury');
    },
    (body: Body) => {
      Reflect.deleteProperty(body, 'transactions');
    },
  ])
    assert.throws(broken(edit), /unexpected source shape/);
  assert.equal(parseChainTxs({ ...answer(), next: null }).next, null);
});

void test('only a well-formed single canonical cursor is passed on to the collector', () => {
  assert.equal(txCursor(CURSOR), CURSOR);
  assert.equal(txCursor(`0-${SIGNATURE}-0`), `0-${SIGNATURE}-0`);
  for (const value of [
    undefined,
    '',
    [CURSOR, CURSOR],
    `${CURSOR}&limit=50`,
    `140-${SIGNATURE}`,
    `0140-${SIGNATURE}-1`,
    `140-${SIGNATURE}-01`,
    `1234567890123456-${SIGNATURE}-0`,
  ])
    assert.equal(txCursor(value), null);
});

void test('a row is labeled plainly with its exact amount and an internal operation link', () => {
  const row = txRow(distribute(), sellerOwners([SELLER]), TREASURY);
  assert.deepEqual(row, {
    key: `${SIGNATURE}:1`,
    at: Date.UTC(2026, 10, 20, 14, 2, 30),
    kind: 'distribute',
    label: 'Paid out',
    channel: 'ChannelAddress1111',
    payTo: 'SellerOwner',
    seller: SELLER,
    amount: 1_500_000n,
    money: true,
    fees: 0n,
    back: 0n,
    detail: [],
    shared: false,
    signature: `${SIGNATURE.slice(0, 6)}…${SIGNATURE.slice(-6)}`,
    href: `/transactions/${CURSOR}`,
  });
  const seal = txRow(parsed().transactions[1]!, new Map(), TREASURY);
  assert.deepEqual(
    [seal.label, seal.at, seal.amount, seal.payTo, seal.seller],
    ['Closed', null, null, null, null],
  );
  const settle = txRow(
    { ...distribute(), kind: 'settle', amount: 0n },
    new Map(),
    TREASURY,
  );
  assert.deepEqual([settle.amount, settle.money], [0n, false]);
  assert.equal(txAmountText(0n), '$0');
  assert.equal(txAmountText(42n), '$0.000042');
  assert.equal(txAmountText(12_345_678_901n), '$12,345.678901');
});

void test('the seller is only the listed, unique owner of the channel payout recipient', () => {
  const owners = sellerOwners([SELLER]);
  const credited = (tx: ChainTx, map = owners) =>
    txRow(tx, map, TREASURY).seller;
  assert.deepEqual(credited(distribute()), SELLER);
  assert.equal(
    credited({ ...distribute(), recipients: [TREASURY, 'SellerOwner'] }),
    null,
  );
  assert.equal(
    credited(
      { ...distribute(), recipients: [TREASURY] },
      sellerOwners([{ nodeId: 'b'.repeat(64), owner: TREASURY }]),
    ),
    null,
  );
  assert.equal(credited({ ...distribute(), recipients: [] }), null);
  assert.equal(
    credited({ ...distribute(), recipients: ['Other', 'SellerOwner'] }),
    null,
  );
  assert.equal(
    credited(
      distribute(),
      sellerOwners([SELLER, { nodeId: 'c'.repeat(64), owner: SELLER.owner }]),
    ),
    null,
  );
  assert.equal(credited(distribute(), sellerOwners([])), null);
});

const txPageHref = (
  days: number | 'all',
  before: string | null,
  verified = '',
) => queryHref(readQuery({ range: String(days), verified }), { before });

void test('pager links keep the range and carry the cursor', () => {
  assert.equal(txPageHref(RANGE.defaultDays, null), '/');
  assert.equal(txPageHref(RANGE.defaultDays, CURSOR), `/?before=${CURSOR}`);
  assert.equal(txPageHref(7, CURSOR), `/?range=7&before=${CURSOR}`);
  assert.equal(txPageHref(90, null), '/');
});

void test('every page URL asks for a 20-row page in canonical order', () => {
  assert.equal(
    chainTxsUrl('https://c.test/v1'),
    'https://c.test/v1/stats/chain/txs?limit=20',
  );
  assert.equal(
    chainTxsUrl('https://c.test/v1', { before: CURSOR }),
    `https://c.test/v1/stats/chain/txs?before=${CURSOR}&limit=20`,
  );
});

void test('transaction pages keep the verified filter, and a new range starts at the newest', () => {
  assert.equal(
    txPageHref(7, CURSOR, '1'),
    `/?range=7&verified=1&before=${CURSOR}`,
  );
  assert.equal(
    rangeHref(`verified=1&before=${CURSOR}`, 30, '/'),
    '/?range=30&verified=1',
  );
});

type Body = ReturnType<typeof answer>;
const SPLIT = {
  paidOut: '213',
  gyblosFees: '9',
  programTreasury: '0',
  refunded: '999778',
  channels: 1,
  unclassified: '0',
};
function payout(kind: string, amountAtomic: string, split: object) {
  const body: Body = answer();
  Object.assign(body.transactions[0]!, { kind, amountAtomic, split });
  return parseChainTxs(body).transactions[0]!;
}

void test('a paid out row shows the seller amount and both fees as one figure', () => {
  const tx = payout('distribute', '213', SPLIT);
  assert.deepEqual(tx.split, {
    paidOut: 213n,
    gyblosFees: 9n,
    programTreasury: 0n,
    refunded: 999_778n,
    channels: 1,
    unclassified: 0n,
  });
  const row = txRow(tx, new Map(), TREASURY);
  assert.deepEqual(
    [row.amount, row.money, row.fees, row.back, row.detail, row.shared],
    [213n, true, 9n, 999_778n, [], false],
  );
  const program = payout('distribute', '213', {
    ...SPLIT,
    programTreasury: '3',
  });
  assert.equal(txRow(program, new Map(), TREASURY).fees, 12n);
});

void test('a rent return shows just what came back, and a zero payout is not money', () => {
  const refund = txRow(
    payout('reclaim', '500', {
      ...SPLIT,
      paidOut: '0',
      gyblosFees: '0',
      refunded: '500',
    }),
    new Map(),
    TREASURY,
  );
  assert.deepEqual(
    [refund.label, refund.amount, refund.fees, refund.back, refund.detail],
    ['Rent returned', 500n, null, null, []],
  );
  const mixed = payout('reclaim', '10', {
    ...SPLIT,
    paidOut: '2',
    refunded: '10',
  });
  assert.ok(
    txRow(mixed, new Map(), TREASURY).detail.includes('to sellers $0.000002'),
  );
  const nothing = txRow(
    payout('distribute', '0', { ...SPLIT, paidOut: '0' }),
    new Map(),
    TREASURY,
  );
  assert.deepEqual([nothing.amount, nothing.money], [0n, false]);
});

void test('a split shared by several channels is labeled as a transaction total and credits no seller', () => {
  const row = txRow(
    payout('distribute', '213', { ...SPLIT, channels: 2 }),
    sellerOwners([SELLER]),
    TREASURY,
  );
  assert.deepEqual(
    [row.shared, row.seller, row.money, row.detail[0]],
    [true, null, false, 'total of 2 channels'],
  );
});

void test('the split is parsed strictly, and an older collector payout amount is not shown as seller proceeds', () => {
  for (const broken of [
    { paidOut: '213', gyblosFees: '9', programTreasury: '0', channels: 1 },
    { ...SPLIT, paidOut: '2.13' },
    { ...SPLIT, gyblosFee: '9', gyblosFees: undefined },
    { ...SPLIT, channels: '1' },
    { ...SPLIT, unclassified: undefined },
    '213',
  ]) {
    const bad: Body = answer();
    Object.assign(bad.transactions[0]!, { split: broken });
    assert.throws(() => parseChainTxs(bad), /unexpected source shape/);
  }
  const older: Body = answer();
  Reflect.deleteProperty(older.transactions[0]!, 'split');
  const legacy = parseChainTxs(older).transactions[0]!;
  assert.deepEqual([legacy.split, legacy.amount], [null, null]);
  const unread = txRow(legacy, new Map(), TREASURY);
  assert.deepEqual(
    [unread.amount, unread.fees, unread.back],
    [null, null, null],
  );
  const kept = parseChainTxs(answer()).transactions[1]!;
  assert.equal(kept.kind, 'seal');
  const settle: Body = answer();
  Object.assign(settle.transactions[1]!, {
    kind: 'settle',
    amountAtomic: '42',
  });
  assert.equal(parseChainTxs(settle).transactions[1]!.amount, 42n);
});

void test('a payout that accounts for less than the vault outflow shows the unclassified remainder', () => {
  const row = txRow(
    payout('distribute', '213', { ...SPLIT, unclassified: '40' }),
    new Map(),
    TREASURY,
  );
  assert.equal(row.detail.at(-1), 'unclassified $0.000040');
});

void test('a transaction page says in one line what happened', () => {
  const title = (kind: ChainTx['kind'], amount: bigint | null) =>
    txTitle({ kind, amount, label: CHAIN_TX_LABELS[kind] });
  assert.equal(title('open', 1_000_000n), '$1.000000 deposited');
  assert.equal(title('top_up', 1_000_000n), '$1.000000 deposited');
  assert.equal(title('settle', 42n), '$0.000042 settled');
  assert.equal(title('settle_and_seal', 0n), 'Closed without spending');
  assert.equal(title('distribute', 9n), '$0.000009 paid out');
  assert.equal(title('distribute', 0n), 'All back to the buyer');
  assert.equal(title('reclaim', 9n), 'Channel rent returned');
  assert.equal(title('request_close', null), 'Close requested');
  assert.equal(title('distribute', null), 'Paid out');
});

void test('where a deposit went: shares of what was spent, and what came back of the deposit', () => {
  const split = {
    ...SPLIT,
    paidOut: '900',
    gyblosFees: '50',
    programTreasury: '50',
    refunded: '9000',
    unclassified: '0',
  };
  const parts = depositSplit(payout('distribute', '900', split));
  assert.equal(parts?.deposited, 10_000n);
  assert.equal(parts?.spent, 1_000n);
  assert.deepEqual(
    parts?.parts.map(({ label, value, share }) => [label, value, share]),
    [
      ['Seller', 900n, 0.9],
      ['Gyblos fee', 50n, 0.05],
      ['Program fee', 50n, 0.05],
      ['Back to buyer', 9000n, 0.9],
    ],
  );
  const unspent = {
    ...split,
    paidOut: '0',
    gyblosFees: '0',
    programTreasury: '0',
  };
  assert.deepEqual(
    depositSplit(payout('distribute', '0', unspent))?.parts.map(
      ({ share }) => share,
    ),
    [0, 0, 0, 1],
  );
  const shares = (paidOut: string, gyblosFees: string) =>
    depositSplit(
      payout('distribute', paidOut, {
        ...split,
        paidOut,
        gyblosFees,
        programTreasury: '1',
      }),
    )?.parts.map(({ share }) => figureLabel(rateFigure(share)));
  assert.deepEqual(shares('3841', '153')?.slice(0, 3), [
    '96.1%',
    '3.8%',
    '< 0.1%',
  ]);
  assert.equal(shares('4808000', '192000')?.[2], '< 0.1%');
  const none = (over: object) =>
    depositSplit({ ...payout('distribute', '900', split), ...over });
  assert.equal(none({ batched: true }), null);
  assert.equal(none({ split: null }), null);
  assert.equal(none({ kind: 'reclaim' }), null);
  const channels = { ...split, channels: 2 };
  assert.equal(depositSplit(payout('distribute', '900', channels)), null);
  const odd = { ...split, unclassified: '3' };
  assert.equal(depositSplit(payout('distribute', '900', odd)), null);
});
