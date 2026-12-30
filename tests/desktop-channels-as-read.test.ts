import assert from 'node:assert/strict';
import { test } from 'node:test';

import { UPTO_CHANNEL_ACCOUNT } from 'x402-upto-metered';

import { MAINNET_RPC_URL } from '@gyblos/config';
import {
  openingChannelsAtomic,
  walletChannelsAtomic,
} from '@gyblos/desktop/channel-rows';
import { channelsAsRead } from '@gyblos/desktop/channels-as-read';
import type { DesktopChannel } from '@gyblos/desktop/channels-model';
import { channelsSince } from '@gyblos/desktop/last-read';
import { BUYER_CHANNEL_STATES } from '@gyblos/node/constants';
import { buyerWalletChannels } from '@gyblos/payments-upto/buyer-funding';

import { moneyChannel, OTHER_PAYER, PAYER } from './support/desktop-money-case';
import {
  chainChannel,
  mainnet,
  network,
} from './support/wallet-channels-chain';

const { DISTRIBUTED } = UPTO_CHANNEL_ACCOUNT.statuses;
const own = { ...moneyChannel(false, '425'), depositAtomic: '999702' };
const other = {
  ...moneyChannel(false, '0'),
  channelId: OTHER_PAYER,
  depositAtomic: '988226',
};

void test('an own channel is returned only with proof, and a scan that misses it still reads it', async () => {
  const finished = await chainChannel({
    payer: PAYER,
    salt: 10n,
    deposit: 5n,
    status: DISTRIBUTED,
  });
  const opened = await chainChannel({ payer: PAYER, salt: 11n, deposit: 7n });
  const read = (slot: number) =>
    buyerWalletChannels(
      PAYER,
      MAINNET_RPC_URL,
      mainnet.usdc,
      network([finished, opened], { slot, unscanned: opened.pubkey }).fetcher,
      [
        { channelId: finished.pubkey, openSlot: 1000 },
        { channelId: opened.pubkey, openSlot: 1000 },
        { channelId: OTHER_PAYER, openSlot: 1000 },
        { channelId: PAYER },
      ],
    );
  const soon = await read(1000 + UPTO_CHANNEL_ACCOUNT.openSlotWindow);
  assert.deepEqual(soon?.returned, [finished.pubkey]);
  assert.deepEqual(
    soon?.channels.map((row) => row.channelId),
    [opened.pubkey],
  );
  const later = await read(1001 + UPTO_CHANNEL_ACCOUNT.openSlotWindow);
  assert.deepEqual(later?.returned, [finished.pubkey, OTHER_PAYER]);
});

void test('a reading corrects what the journal has not recorded yet', () => {
  const row = { ...own, returnsAtomic: '999277' };
  const read = (
    held: { depositAtomic: string; heldAtomic: string } | null,
    returned: string[] = [],
    rows: DesktopChannel[] = [row],
  ) =>
    channelsAsRead(rows, {
      returned,
      channels: held ? [{ channelId: row.channelId, ...held }] : [],
    });
  assert.deepEqual(read(null, [row.channelId]), {
    channels: [{ ...row, refundSettled: true }],
    elsewhere: [],
  });
  assert.equal(read(null), null);
  assert.equal(read({ depositAtomic: '424', heldAtomic: '424' }), null);
  assert.deepEqual(
    read({ depositAtomic: '1999702', heldAtomic: '1999702' })?.channels,
    [{ ...row, depositAtomic: '1999702', returnsAtomic: '1999277' }],
  );
  assert.equal(
    read({ depositAtomic: '999702', heldAtomic: '999000' })?.channels[0]
      ?.returnsAtomic,
    '999000',
  );
  const opening = { ...moneyChannel(true), channelId: row.channelId };
  assert.deepEqual(read(null, [], [opening])?.channels, [opening]);
  const closed = { ...row, state: BUYER_CHANNEL_STATES.CLOSED };
  assert.deepEqual(
    read({ depositAtomic: '999702', heldAtomic: '999702' }, [], [closed]),
    {
      channels: [closed],
      elsewhere: [{ channelId: row.channelId, heldAtomic: '999277' }],
    },
  );
});

const opening = moneyChannel(true);
const landed = { ...moneyChannel(false, '20000'), depositAtomic: '1000000' };
const lastRead = (channels: DesktopChannel[]) => ({
  channels,
  elsewhere: [],
  wallet: { payer: PAYER, balanceAtomic: '3000000' },
});

void test('a deposit that lands after the last reading is a channel at once, in the wallet until the balance falls by it', () => {
  for (const before of [[opening], []]) {
    assert.deepEqual(channelsSince([landed], lastRead(before), '3000000'), {
      channels: [landed],
      counted: [
        {
          ...landed,
          state: BUYER_CHANNEL_STATES.OPENING,
          depositPending: true,
        },
      ],
      elsewhere: [],
    });
    assert.deepEqual(channelsSince([landed], lastRead(before), '2000000'), {
      channels: [landed],
      counted: [landed],
      elsewhere: [],
    });
    for (const shown of ['2500000', '4000000'])
      assert.equal(channelsSince([landed], lastRead(before), shown), null);
  }
  const elsewhere = [{ channelId: landed.channelId, heldAtomic: '1000000' }];
  const found = { ...lastRead([]), elsewhere };
  assert.equal(channelsSince([landed], found, '3000000'), null);
});

void test('the last channels are kept only while the money they describe has not moved', () => {
  const recharged = { ...landed, depositAtomic: '1500000' };
  const kept = (rows: DesktopChannel[], before: DesktopChannel[], at: string) =>
    channelsSince(rows, lastRead(before), at)?.channels ?? null;
  assert.deepEqual(kept([recharged], [landed], '3000000'), [landed]);
  assert.deepEqual(kept([recharged], [landed], '2500000'), [recharged]);
  const spent = { ...recharged, usedAtomic: '1000001' };
  assert.equal(kept([spent], [landed], '3000000'), null);
  const closed = { ...landed, state: BUYER_CHANNEL_STATES.CLOSED };
  assert.equal(kept([closed], [], '3000000'), null);
  assert.equal(kept([closed], [landed], '3000000'), null);
  assert.deepEqual(kept([closed], [closed], '3000000'), [closed]);
});

void test('a reading that finds nothing shows the return, and one that finds the deposit shows the channel open', () => {
  const { OPENING, OPEN, RETURNING, CLOSED } = BUYER_CHANNEL_STATES;
  const row = { ...own, returnsAtomic: '999277' };
  const read = (journal: DesktopChannel, holds: boolean) =>
    channelsAsRead([journal], {
      returned: holds ? [] : [journal.channelId],
      channels: holds
        ? [
            {
              channelId: journal.channelId,
              depositAtomic: journal.depositAtomic,
              heldAtomic: journal.depositAtomic,
            },
          ]
        : [],
    })?.channels[0];
  const returning = { ...row, state: RETURNING, refundSettled: true };
  assert.equal(read(returning, false)?.state, CLOSED);
  assert.equal(read(returning, true)?.state, RETURNING);
  const pending = { ...moneyChannel(true), state: OPENING };
  assert.deepEqual(
    [read(pending, true)?.state, read(pending, true)?.depositPending],
    [OPEN, false],
  );
});

void test('a deposit moved from seller to seller keeps its total at every step the journal and the balance take', () => {
  const { OPENING, OPEN, RETURNING, CLOSED } = BUYER_CHANNEL_STATES;
  const first = { ...own, usedAtomic: '8', depositAtomic: '988183' };
  const steps = [first, other].flatMap((from, index) => {
    const amount = String(BigInt(from.depositAtomic) - BigInt(from.usedAtomic));
    const ended = { ...from, returnsAtomic: amount };
    const next = {
      ...moneyChannel(true),
      channelId: 'next ' + index,
      depositAtomic: amount,
      returnsAtomic: amount,
    };
    const returning = { ...ended, state: RETURNING };
    const settled = { ...returning, refundSettled: true };
    const closed = { ...ended, state: CLOSED };
    const journal: [DesktopChannel[], string[]][] = [
      [[ended], ['0']],
      [[returning], ['0', amount]],
      [[settled], ['0', amount]],
      [[closed], ['0', amount]],
      [
        [closed, { ...next, state: OPENING }],
        ['0', amount],
      ],
      [
        [closed, { ...next, state: OPEN, depositPending: false }],
        ['0', amount],
      ],
    ];
    return journal.flatMap(([rows, balances]) =>
      balances.map((shown) => ({ from, amount, rows, shown })),
    );
  });
  assert.equal(steps.length, 22);
  for (const { from, amount, rows, shown } of steps) {
    const since = channelsSince(
      rows,
      {
        channels: [from],
        elsewhere: [],
        wallet: { payer: PAYER, balanceAtomic: '0' },
      },
      shown,
    );
    const where = JSON.stringify([rows.map((row) => row.state), shown]);
    assert.ok(since, where);
    const total =
      BigInt(shown) -
      openingChannelsAtomic(since.counted) +
      openingChannelsAtomic(since.channels) +
      (walletChannelsAtomic(since) ?? 0n);
    assert.equal(String(total), amount, where);
  }
});
