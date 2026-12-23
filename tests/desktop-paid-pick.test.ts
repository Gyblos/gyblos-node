import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { test } from 'node:test';

import { BATCH_SESSION_DEFAULTS } from '@gyblos/config/batch-session';
import { DEVNET } from '@gyblos/config/network';
import {
  autoFundingAvailable,
  pinnedFundingNotice,
  type BuyerFunding,
} from '@gyblos/desktop/funding-model';
import {
  channelLimitAmountError,
  channelLimitView,
  PAID_PICK_DEFAULT_MAXIMUM_ATOMIC,
  PAID_PICK_STEP,
  paidPickFunded,
  paidPickMaximum,
  paidPickShortfall,
  paidPickStep,
  paidPickWaitsForQuestion,
} from '@gyblos/desktop/paid-pick';
import { SESSION_CODES } from '@gyblos/protocol/payment-session';

void test('a channel still opening is waited for instead of showing the limit', () => {
  assert.equal(
    paidPickStep({
      configured: true,
      maxAtomic: '1000000',
      poolLimited: true,
      opening: true,
    }),
    PAID_PICK_STEP.OPENING,
  );
});

void test('an opening channel the pool accepts does not open the notice', () => {
  assert.equal(
    paidPickStep({
      configured: true,
      maxAtomic: '1000000',
      opening: true,
    }),
    PAID_PICK_STEP.READY,
  );
});

void test('an opening channel does not block a pick that existing escrow already covers', () => {
  assert.equal(
    paidPickStep({
      configured: true,
      maxAtomic: '1000000',
      poolLimited: true,
      opening: true,
      covered: true,
    }),
    PAID_PICK_STEP.READY,
  );
});

void test('a limit without an opening channel still shows the limit step', () => {
  assert.equal(
    paidPickStep({ configured: true, maxAtomic: '1000000', poolLimited: true }),
    PAID_PICK_STEP.LIMIT,
  );
});

void test('the limit view shows the free room under the continue limit and what a new channel still needs', () => {
  assert.deepEqual(
    channelLimitView({
      limitAtomic: '5000000',
      committedAtomic: '3000000',
      depositAtomic: '2000000',
    }),
    { freeAtomic: '2000000', missingAtomic: '0', minimumAtomic: '5000000' },
  );
  assert.deepEqual(
    channelLimitView({
      limitAtomic: '4000000',
      committedAtomic: '3000000',
      depositAtomic: '2000000',
    }),
    {
      freeAtomic: '1000000',
      missingAtomic: '1000000',
      minimumAtomic: '5000000',
    },
  );
});

void test('a continue limit below the open channels leaves no free room', () => {
  assert.equal(
    channelLimitView({
      limitAtomic: '1000000',
      committedAtomic: '3000000',
      depositAtomic: '2000000',
    }).freeAtomic,
    '0',
  );
});

void test('a raised limit must cover the open channels and the next deposit before it is sent', () => {
  assert.equal(
    channelLimitAmountError('abc', '5000000'),
    'Enter a valid USDC amount.',
  );
  assert.match(channelLimitAmountError('4.99', '5000000'), /^Enter at least /);
  assert.equal(channelLimitAmountError('5', '5000000'), '');
});

void test('a configured pick with a saved maximum is ready without a dialog', () => {
  assert.equal(
    paidPickStep({ configured: true, maxAtomic: '1000000' }),
    PAID_PICK_STEP.READY,
  );
});

void test('an unset maximum is saved with the default instead of asking the buyer for an amount', () => {
  assert.equal(
    paidPickStep({ configured: true, maxAtomic: '0' }),
    PAID_PICK_STEP.CONFIGURE,
  );
  assert.equal(
    paidPickMaximum('0', PAID_PICK_DEFAULT_MAXIMUM_ATOMIC),
    PAID_PICK_DEFAULT_MAXIMUM_ATOMIC,
  );
  assert.equal(
    PAID_PICK_DEFAULT_MAXIMUM_ATOMIC,
    BATCH_SESSION_DEFAULTS.maxDepositAtomic,
  );
  assert.equal(paidPickMaximum('250000', '1000000'), '250000');
});

void test('an unset maximum is never saved above a smaller channel deposit', () => {
  assert.equal(paidPickMaximum('0', '500000'), '500000');
  assert.equal(paidPickMaximum('1000000', '500000'), '500000');
  assert.equal(paidPickMaximum('250000', '500000'), '250000');
});

void test('a profile without channel terms is configured once, not asked to confirm', () => {
  assert.equal(
    paidPickStep({ configured: false, maxAtomic: '1000000' }),
    PAID_PICK_STEP.CONFIGURE,
  );
});

void test('a limit on a seller whose open channel covers the maximum does not stop the pick', () => {
  assert.equal(
    paidPickStep({
      configured: true,
      maxAtomic: '1000000',
      poolLimited: true,
      covered: true,
    }),
    PAID_PICK_STEP.READY,
  );
});

void test('a limit without a verdict that the open channel covers the next question stops the pick', () => {
  assert.equal(
    paidPickStep({
      configured: true,
      maxAtomic: '1000000',
      poolLimited: true,
      covered: false,
    }),
    PAID_PICK_STEP.LIMIT,
  );
});

void test('the chat reports no channel limit while the open channel covers the maximum', () => {
  const payer = 'Buyer1111111111111111111111111111111111111';
  assert.equal(
    autoFundingAvailable(
      { payer, depositAtomic: '1000000', maxAtomic: '1000000' },
      [
        {
          network: DEVNET,
          payer,
          balanceAtomic: null,
          channelRemainingAtomic: '1000000',
          faucetAvailable: true,
          poolLimited: true,
        },
      ],
    ),
    true,
  );
});

void test('a funded pick that needs a replacement channel is refused by chat when automatic channels are off', () => {
  const payer = 'Buyer1111111111111111111111111111111111111';
  const policy = {
    payer,
    depositAtomic: '1000000',
    maxAtomic: '1000000',
    automaticChannels: false,
  };
  const funding: BuyerFunding = {
    network: DEVNET,
    payer,
    faucetAvailable: false,
    balanceAtomic: '2000000',
    channelRemainingAtomic: '0',
    channelBlocker: SESSION_CODES.REPLACEMENT_REQUIRED,
  };
  const available = autoFundingAvailable(policy, [funding]);
  assert.equal(available, SESSION_CODES.REPLACEMENT_REQUIRED);
  assert.equal(paidPickFunded(available), true);
  assert.equal(typeof pinnedFundingNotice(funding, policy), 'string');
});

void test('a pick is ready only when chat would send with the same funds', () => {
  const payer = 'Buyer1111111111111111111111111111111111111';
  const policy = { payer, depositAtomic: '1000000', maxAtomic: '1000000' };
  const observed = (fields: Partial<BuyerFunding>): BuyerFunding[] => [
    {
      network: DEVNET,
      payer,
      faucetAvailable: false,
      balanceAtomic: null,
      channelRemainingAtomic: null,
      ...fields,
    },
  ];
  assert.equal(
    paidPickFunded(
      autoFundingAvailable(
        policy,
        observed({
          balanceAtomic: '0',
          channelRemainingAtomic: '10000',
          renewalDepositAtomic: '1000000',
        }),
      ),
    ),
    false,
  );
  assert.equal(
    paidPickFunded(
      autoFundingAvailable(
        policy,
        observed({ balanceAtomic: '0', channelRemainingAtomic: '1000000' }),
      ),
    ),
    true,
  );
  assert.equal(
    paidPickFunded(
      autoFundingAvailable(
        policy,
        observed({ balanceAtomic: '2000000', channelRemainingAtomic: null }),
      ),
    ),
    true,
  );
  assert.equal(
    paidPickFunded(
      autoFundingAvailable(
        policy,
        observed({ balanceAtomic: null, channelRemainingAtomic: null }),
      ),
    ),
    false,
  );
  assert.equal(paidPickFunded(SESSION_CODES.REPLACEMENT_REQUIRED), true);
});

void test('a renewal counts the open channel escrow, so the amount asked is what the buyer still lacks', () => {
  const payer = 'Buyer1111111111111111111111111111111111111';
  const policy = { payer, depositAtomic: '1000000', maxAtomic: '1000000' };
  const funding: BuyerFunding = {
    network: DEVNET,
    payer,
    faucetAvailable: false,
    balanceAtomic: '100000',
    channelId: 'channel-1',
    channelRemainingAtomic: '800000',
    renewalDepositAtomic: '1000000',
  };
  assert.equal(autoFundingAvailable(policy, [funding]), false);
  assert.deepEqual(paidPickShortfall(funding, policy.depositAtomic), {
    balance: '100000',
    missing: '100000',
  });
  assert.equal(
    autoFundingAvailable(policy, [{ ...funding, balanceAtomic: '200000' }]),
    true,
  );
});

void test('without a renewal the open channel escrow is not counted toward the amount asked', () => {
  const funding: BuyerFunding = {
    network: DEVNET,
    payer: 'Buyer1111111111111111111111111111111111111',
    faucetAvailable: false,
    balanceAtomic: '100000',
    channelId: 'channel-1',
    channelRemainingAtomic: '800000',
  };
  assert.deepEqual(paidPickShortfall(funding, '1000000'), {
    balance: '100000',
    missing: '900000',
  });
});

void test('a renewal whose wallet and escrow sum past the atomic range is funded, not an error', () => {
  const payer = 'Buyer1111111111111111111111111111111111111';
  const policy = { payer, depositAtomic: '1000000', maxAtomic: '1000000' };
  const funding: BuyerFunding = {
    network: DEVNET,
    payer,
    faucetAvailable: false,
    balanceAtomic: '18446744073709551615',
    channelId: 'channel-1',
    channelRemainingAtomic: '1',
    renewalDepositAtomic: '1000000',
  };
  assert.equal(paidPickShortfall(funding, policy.depositAtomic), null);
  assert.equal(autoFundingAvailable(policy, [funding]), true);
});

void test('the paid seller dialog has no seller confirmation or per-response amount field', async () => {
  const source = await readFile(
    'apps/desktop/src/ui/PaidSellerDialog.tsx',
    'utf8',
  );
  assert.doesNotMatch(source, /Confirm seller/);
  assert.doesNotMatch(source, /paid-response-maximum/);
  assert.doesNotMatch(source, /Maximum per response/);
});

void test('a continue limit does not stop a pick the buyer verdict says the open channel covers', () => {
  assert.equal(
    paidPickStep({
      configured: true,
      maxAtomic: '1000000',
      poolLimited: true,
      covered: true,
    }),
    PAID_PICK_STEP.READY,
  );
});

void test('a continue limit stops the pick when the buyer verdict does not cover the next question', () => {
  assert.equal(
    paidPickStep({
      configured: true,
      maxAtomic: '1000000',
      poolLimited: true,
      covered: false,
    }),
    PAID_PICK_STEP.LIMIT,
  );
});

void test('a pick only idle channels can fund waits for the question, so picking a seller closes nothing', () => {
  const waits = (
    balanceAtomic: string | null,
    channelRemainingAtomic: string | null = null,
  ) =>
    paidPickWaitsForQuestion(
      { balanceAtomic, channelRemainingAtomic },
      '1000000',
    );
  assert.equal(waits('600'), true);
  assert.equal(waits('9999'), true);
  assert.equal(waits('10000'), false);
  assert.equal(waits('600', '500000'), false);
  assert.equal(waits(null), false);
  assert.equal(paidPickWaitsForQuestion(null, '1000000'), false);
});

void test('every way to finish a paid pick tells the app whether the channel waits for the question', async () => {
  const dialog = await readFile(
    'apps/desktop/src/ui/PaidSellerDialog.tsx',
    'utf8',
  );
  assert.match(
    dialog,
    /picked\.confirm\(\s*policyId,\s*paidPickWaitsForQuestion\(check\.funding, policy\?\.depositAtomic\),?\s*\)/,
  );
  const app = await readFile('apps/desktop/src/desktop-app.tsx', 'utf8');
  assert.match(
    app,
    /preparation\.select\(waits \? undefined : paidModel\.offerId\)/,
  );
});
