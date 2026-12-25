import assert from 'node:assert/strict';
import test from 'node:test';

import { SOLANA_NETWORKS } from '@gyblos/config/network';
import { MAINNET_PILOT_MAX_USDC_ATOMIC } from '@gyblos/core/constants';
import { pilotFunding } from '@gyblos/desktop/funding-model';
import {
  NETWORK_LABELS,
  parseDesktopNetwork,
} from '@gyblos/desktop/network-model';
import {
  parseRecoveryChannels,
  RECOVERY_STATE,
  recoveryAge,
  recoveryMinutesLeft,
  recoverySolShortfall,
  solAmount,
} from '@gyblos/desktop/recovery-model';
import {
  RECOVERY_VIEW,
  recoveryNotice,
  recoveryRowLine,
  recoveryStartable,
  recoveryView,
} from '@gyblos/desktop/recovery-view';
import { emptyX402, paidSellerLimitNotice } from '@gyblos/desktop/x402-model';

import { policy } from './support/desktop-stream';

const seller = '4zTeC5mVqWLruDexgU2mV66p9t5vCA9JyiZqdGDUspap';
const channelId = '4Ui1dfvqbFx9CtjXNcKajHdr7aKT1nbYRiYjB1s7umNy';
const gone = {
  channelId,
  seller,
  model: 'Llama 3.3 70B',
  depositAtomic: '1000000',
  spentAtomic: '380000',
  returnAtomic: '620000',
  state: RECOVERY_STATE.GONE,
  lastSeenAt: 1_700_000_000_000,
  feeLamports: '1000000',
  solLamports: '0',
  resumesAfterRestart: false,
};

void test('the network bridge accepts only devnet and mainnet readings', () => {
  assert.equal(
    parseDesktopNetwork({ network: SOLANA_NETWORKS.MAINNET }),
    SOLANA_NETWORKS.MAINNET,
  );
  assert.equal(
    parseDesktopNetwork({ network: SOLANA_NETWORKS.DEVNET }),
    SOLANA_NETWORKS.DEVNET,
  );
  for (const value of [
    null,
    'mainnet',
    { network: 'testnet' },
    { network: SOLANA_NETWORKS.MAINNET, extra: true },
  ])
    assert.equal(parseDesktopNetwork(value), null);
  assert.equal(NETWORK_LABELS[SOLANA_NETWORKS.DEVNET], 'Testnet');
  assert.equal(NETWORK_LABELS[SOLANA_NETWORKS.MAINNET], 'Mainnet');
});

void test('pilot funding shows what is missing below the cap and how many channels it covers', () => {
  const cap = MAINNET_PILOT_MAX_USDC_ATOMIC;
  assert.deepEqual(pilotFunding('400000'), {
    missingAtomic: '600000',
    channels: 0,
  });
  assert.deepEqual(pilotFunding('0'), {
    missingAtomic: cap,
    channels: 0,
  });
  assert.deepEqual(pilotFunding(cap), {
    missingAtomic: '0',
    channels: 1,
  });
  assert.deepEqual(pilotFunding('2500000'), {
    missingAtomic: '0',
    channels: 2,
  });
});

void test('recovery rows are validated and only a finished one returns more than deposit minus spent', () => {
  assert.deepEqual(parseRecoveryChannels([gone]), [gone]);
  const graced = { ...gone, graceSeconds: 900 };
  assert.deepEqual(parseRecoveryChannels([graced]), [graced]);
  const done = {
    ...gone,
    state: RECOVERY_STATE.DONE,
    signature:
      '5VERv8NMvzbJMEkV8xnrLkEaWRtSz9CosKDYjCJjBRnbJLgp8uirBgmQpjKhoR4tjF3ZpRzrFmBV6UjKdiSZkQUW',
  };
  assert.deepEqual(parseRecoveryChannels([done]), [done]);
  const recharged = { ...done, returnAtomic: '1100000' };
  assert.deepEqual(parseRecoveryChannels([recharged]), [recharged]);
  for (const row of [
    { ...gone, returnAtomic: '700000' },
    { ...gone, returnAtomic: '1100000' },
    { ...done, returnAtomic: '1' },
    { ...gone, spentAtomic: '1000001', returnAtomic: '0' },
    { ...gone, state: 'closing' },
    { ...gone, seller: 'not an address' },
    { ...gone, signature: 'x' },
    { ...gone, solLamports: '-1' },
    { ...gone, private: 'value' },
    { ...gone, graceSeconds: 0 },
  ])
    assert.equal(parseRecoveryChannels([row]), null, JSON.stringify(row));
  assert.equal(parseRecoveryChannels('rows'), null);
});

void test('recovery waits for enough SOL to pay every remaining fee', () => {
  assert.equal(recoverySolShortfall(gone), '1000000');
  assert.equal(
    recoverySolShortfall({ ...gone, solLamports: '400000' }),
    '600000',
  );
  assert.equal(recoverySolShortfall({ ...gone, solLamports: '1000000' }), '0');
  assert.equal(recoverySolShortfall({ ...gone, solLamports: null }), null);
});

void test('SOL amounts are exact decimal lamports without trailing zeros', () => {
  assert.equal(solAmount('1000000'), '0.001 SOL');
  assert.equal(solAmount('0'), '0 SOL');
  assert.equal(solAmount('1500000000'), '1.5 SOL');
  assert.equal(solAmount('5000'), '0.000005 SOL');
});

void test('recovery times read as short relative labels', () => {
  const now = 1_700_000_000_000;
  const minute = 60_000;
  assert.equal(recoveryAge(now - 30_000, now), 'Just now');
  assert.equal(recoveryAge(now - 5 * minute, now), '5 min ago');
  assert.equal(recoveryAge(now - 125 * minute, now), '2 h ago');
  assert.equal(recoveryAge(now - 3 * 24 * 60 * minute, now), '3 days ago');
  assert.equal(recoveryMinutesLeft(now + 11.5 * minute, now), 12);
  assert.equal(recoveryMinutesLeft(now - minute, now), 0);
});

void test('the paid-seller channel notice names no network, so Mainnet users never read devnet', () => {
  const notice =
    paidSellerLimitNotice({ ...policy, maxAtomic: '10000' }, emptyX402()) ?? '';
  assert.match(notice, /USDC payment channel/);
  assert.doesNotMatch(notice, /devnet|testnet|mainnet/i);
});

void test('a waiting recovery that will not resume is halted and offers Try again once ready', () => {
  const now = 1_700_000_000_000;
  const minute = 60_000;
  const waiting = {
    ...gone,
    state: RECOVERY_STATE.WAITING,
    readyAt: now + 12 * minute,
    resumesAfterRestart: true,
  };
  const halted = { ...waiting, resumesAfterRestart: false };
  assert.equal(recoveryView(gone), RECOVERY_VIEW.GONE);
  assert.equal(recoveryView(waiting), RECOVERY_VIEW.WAITING);
  assert.equal(recoveryView(halted), RECOVERY_VIEW.HALTED);
  assert.equal(
    recoveryView({ ...gone, state: RECOVERY_STATE.DONE }),
    RECOVERY_VIEW.DONE,
  );
  assert.equal(recoveryStartable(gone, now), true);
  assert.equal(recoveryStartable(waiting, now + 13 * minute), false);
  assert.equal(recoveryStartable(halted, now), false);
  assert.equal(recoveryStartable(halted, now + 12 * minute), true);
  const { readyAt: _readyAt, ...unscheduled } = halted;
  assert.equal(recoveryStartable(unscheduled, now), true);
  assert.match(recoveryNotice(waiting, now), /resumes if you restart Gyblos/);
  assert.doesNotMatch(recoveryNotice(waiting, now), /Keep Gyblos open/);
  assert.match(recoveryNotice(halted, now), /won’t retry on its own/);
  assert.match(recoveryNotice(halted, now), /try again in about 12 min/i);
  assert.match(recoveryNotice(unscheduled, now), /Try again to continue/);
  assert.match(
    recoveryRowLine(halted, now),
    /0\.62 USDC is still in its channel/,
  );
  assert.match(
    recoveryRowLine(waiting, now),
    /returns to your wallet in about 12 min/,
  );
});
