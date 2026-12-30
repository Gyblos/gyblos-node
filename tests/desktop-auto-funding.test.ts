import assert from 'node:assert/strict';
import { test } from 'node:test';

import { DEVNET } from '@gyblos/config/network';
import { readAutoFunding } from '@gyblos/desktop/buyer-funding-reads';
import {
  autoFundingAvailable,
  FUNDING,
  sellerChannelStatus,
  sellerResponseLimit,
} from '@gyblos/desktop/funding-model';
import { SESSION_CODES } from '@gyblos/protocol/payment-session';

const payer = '11111111111111111111111111111111';

void test('Auto checks reusable channel funds before asking for a new deposit', () => {
  const policy = { payer, maxAtomic: '10000', depositAtomic: '1000000' };
  const zero = {
    payer,
    network: DEVNET,
    balanceAtomic: '0',
    channelRemainingAtomic: null,
    faucetAvailable: true,
  };
  assert.equal(autoFundingAvailable(policy, [zero]), false);
  assert.equal(
    autoFundingAvailable(policy, [
      zero,
      { ...zero, channelRemainingAtomic: '15000' },
    ]),
    true,
  );
  assert.equal(
    autoFundingAvailable(policy, [{ ...zero, balanceAtomic: null }]),
    null,
  );
});

void test('a closed channel explains the paid seller refusal independently of available wallet evidence', () => {
  for (const balanceAtomic of [null, '0', '2000000']) {
    const policy = { payer, maxAtomic: '10000', depositAtomic: '1000000' };
    const funding = {
      payer,
      network: DEVNET,
      balanceAtomic,
      channelBlocker: SESSION_CODES.CLOSED,
      channelRemainingAtomic: null,
      faucetAvailable: balanceAtomic !== null,
    };
    assert.equal(autoFundingAvailable(policy, [funding]), SESSION_CODES.CLOSED);
  }
});

void test('a funded wallet cannot expand the authority of the channel selected for a response', () => {
  const funding = {
    network: DEVNET,
    payer,
    balanceAtomic: '2000000',
    channelRemainingAtomic: '600000',
    faucetAvailable: true,
  } as const;
  assert.equal(sellerResponseLimit(funding, '1000000'), '600000');
  assert.equal(
    sellerResponseLimit(
      { ...funding, channelRemainingAtomic: null },
      '1000000',
    ),
    '1000000',
  );
});

void test('seller channel review keeps wallet evidence separate from verified reusable escrow', () => {
  const snapshot = {
    network: DEVNET,
    payer,
    balanceAtomic: '0',
    faucetAvailable: true,
    channelId: payer,
    channelRemainingAtomic: '1000',
  };
  assert.equal(sellerChannelStatus(snapshot).label, 'Ready');
  assert.equal(
    sellerChannelStatus({ ...snapshot, balanceAtomic: null }).label,
    'Ready',
  );
  assert.deepEqual(sellerChannelStatus(null), {
    label: 'Could not check',
    description:
      "We couldn't check your channel with this seller. Try again in a minute.",
  });
  assert.equal(
    sellerChannelStatus({
      ...snapshot,
      channelId: undefined,
      channelRemainingAtomic: null,
    }).label,
    'No verified channel',
  );
  for (const [channelBlocker, label] of [
    [SESSION_CODES.EXPIRED, 'Expired'],
    [SESSION_CODES.CLOSED, 'Settled'],
    [SESSION_CODES.STATUS_UNKNOWN, 'Could not check'],
    [SESSION_CODES.REPLACEMENT_REQUIRED, 'Needs review'],
  ] as const) {
    assert.equal(
      sellerChannelStatus({ ...snapshot, channelBlocker }).label,
      label,
    );
  }
});

void test('Auto and a pinned seller show the buyer reason for each verified refusal', async () => {
  const { autoFundingNotice, pinnedFundingNotice } =
    await import('@gyblos/desktop/funding-model');
  const { channelBlockerMessage } =
    await import('@gyblos/node/buyer-channel-message');
  const policy = { payer, maxAtomic: '10000', depositAtomic: '1000000' };
  const funded = {
    network: DEVNET,
    payer,
    balanceAtomic: '2000000',
    channelRemainingAtomic: null,
    faucetAvailable: true,
  };
  for (const channelBlocker of [
    SESSION_CODES.STATUS_UNKNOWN,
    SESSION_CODES.CLOSED,
  ]) {
    assert.equal(
      autoFundingNotice(channelBlocker),
      channelBlockerMessage(channelBlocker),
    );
    assert.equal(
      pinnedFundingNotice({ ...funded, channelBlocker }, policy),
      channelBlockerMessage(channelBlocker),
    );
  }
  assert.equal(
    pinnedFundingNotice(null, policy),
    channelBlockerMessage(SESSION_CODES.STATUS_UNKNOWN),
  );
  assert.equal(pinnedFundingNotice(funded, policy), undefined);
  assert.equal(
    pinnedFundingNotice(
      { ...funded, channelBlocker: SESSION_CODES.REPLACEMENT_REQUIRED },
      policy,
    ),
    channelBlockerMessage(SESSION_CODES.REPLACEMENT_REQUIRED),
  );
});

void test('a confirmed pinned seller requires spendable escrow or a verified and affordable new deposit', async () => {
  const { pinnedFundingNotice } = await import('@gyblos/desktop/funding-model');
  const policy = { payer, maxAtomic: '10000', depositAtomic: '1000000' };
  const wallet = {
    network: DEVNET,
    payer,
    channelRemainingAtomic: null,
    faucetAvailable: true,
    balanceAtomic: '2000000',
  };
  for (const funding of [
    { ...wallet, balanceAtomic: null },
    { ...wallet, poolLimited: true as const },
    {
      ...wallet,
      channelRemainingAtomic: '9999',
      channelBlocker: SESSION_CODES.REPLACEMENT_REQUIRED,
    },
  ])
    assert.ok(pinnedFundingNotice(funding, policy));
  assert.equal(pinnedFundingNotice(wallet, policy), undefined);
  assert.equal(
    pinnedFundingNotice({ ...wallet, balanceAtomic: '999999' }, policy),
    undefined,
  );
  assert.equal(
    pinnedFundingNotice(
      { ...wallet, balanceAtomic: null, channelRemainingAtomic: '10000' },
      policy,
    ),
    undefined,
  );
});

void test('an open channel that covers the next question is usable without a new deposit or a wallet top-up', () => {
  const policy = { payer, maxAtomic: '1000000', depositAtomic: '1000000' };
  assert.equal(
    autoFundingAvailable(policy, [
      {
        payer,
        network: DEVNET,
        balanceAtomic: '0',
        channelRemainingAtomic: '999800',
        faucetAvailable: true,
      },
    ]),
    true,
  );
});

void test('under ask-when-exhausted, a channel the buyer verdict covers is not asked for a new deposit', () => {
  const policy = { payer, maxAtomic: '1000000', depositAtomic: '1000000' };
  assert.equal(
    autoFundingAvailable(policy, [
      {
        payer,
        network: DEVNET,
        balanceAtomic: '0',
        channelRemainingAtomic: '500000',
        faucetAvailable: true,
      },
    ]),
    true,
  );
});

void test('a continue limit does not stop funding while the open channel covers the next question', () => {
  const policy = { payer, maxAtomic: '1000000', depositAtomic: '1000000' };
  assert.equal(
    autoFundingAvailable(policy, [
      {
        payer,
        network: DEVNET,
        balanceAtomic: '0',
        channelRemainingAtomic: '999800',
        poolLimited: true,
        faucetAvailable: true,
      },
    ]),
    true,
  );
});

void test('a replacement the buyer requires is still asked for when the open channel does not cover the next question', () => {
  const policy = { payer, maxAtomic: '1000000', depositAtomic: '1000000' };
  assert.equal(
    autoFundingAvailable(policy, [
      {
        payer,
        network: DEVNET,
        balanceAtomic: '0',
        channelRemainingAtomic: '999800',
        channelBlocker: SESSION_CODES.REPLACEMENT_REQUIRED,
        faucetAvailable: true,
      },
    ]),
    SESSION_CODES.REPLACEMENT_REQUIRED,
  );
});

void test('a wallet below the default deposit opens a new channel with its balance once it covers the minimum deposit', async () => {
  const { openingShortfall, pinnedFundingNotice } =
    await import('@gyblos/desktop/funding-model');
  const policy = { payer, maxAtomic: '10000', depositAtomic: '1000000' };
  const wallet = {
    payer,
    network: DEVNET,
    balanceAtomic: '999171',
    channelRemainingAtomic: null,
    faucetAvailable: true,
  };
  assert.equal(autoFundingAvailable(policy, [wallet]), true);
  assert.equal(pinnedFundingNotice(wallet, policy), undefined);
  assert.equal(
    autoFundingAvailable(policy, [{ ...wallet, balanceAtomic: '9999' }]),
    false,
  );
  assert.equal(openingShortfall('999171', '1000000'), '0');
  assert.equal(openingShortfall('9999', '1000000'), '1');
  assert.equal(openingShortfall('0', '5000'), '5000');
});

void test('Auto can use the second seller when checks share one review slot', async () => {
  const policy = { payer, maxAtomic: '10000', depositAtomic: '1000000' };
  let busy = false;
  const observations = await readAutoFunding(
    [{ offerId: 'first' }, { offerId: 'second' }],
    async (id) => {
      const wallet = {
        payer,
        network: DEVNET,
        balanceAtomic: '0',
        faucetAvailable: true,
        channelRemainingAtomic: null,
      };
      if (busy)
        return { ...wallet, channelBlocker: SESSION_CODES.STATUS_UNKNOWN };
      busy = true;
      await Promise.resolve();
      busy = false;
      return {
        ...wallet,
        channelRemainingAtomic: id === 'second' ? '15000' : null,
      };
    },
    () => true,
  );
  assert.equal(autoFundingAvailable(policy, observations), true);
});
