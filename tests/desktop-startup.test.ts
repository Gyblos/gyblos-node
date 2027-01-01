// Startup readiness uses public-only states, without Electron, keys or real networking.
import assert from 'node:assert/strict';
import { test } from 'node:test';

import {
  ONBOARDING_PROGRESS,
  ONBOARDING_STAGE,
  onboardingStage,
} from '@gyblos/desktop/onboarding-state';
import { parseWalletSummary, WALLET_STATUS } from '@gyblos/desktop/wallet';

function state(status: (typeof WALLET_STATUS)[keyof typeof WALLET_STATUS]) {
  return parseWalletSummary({
    status,
    address:
      status === WALLET_STATUS.READY
        ? '11111111111111111111111111111111'
        : null,
    fundingEnabled: false,
    backupVerified: false,
  });
}

void test('first run distinguishes a loading wallet from an unavailable one', () => {
  assert.equal(
    onboardingStage(
      state(WALLET_STATUS.LOADING),
      null,
      ONBOARDING_PROGRESS.NONE,
    ),
    ONBOARDING_STAGE.LOADING,
  );
  assert.equal(
    onboardingStage(
      state(WALLET_STATUS.UNAVAILABLE),
      null,
      ONBOARDING_PROGRESS.NONE,
    ),
    ONBOARDING_STAGE.UNAVAILABLE,
  );
});

void test('recovery leaves funding and backup verification disabled', () => {
  const wallet = state(WALLET_STATUS.RECOVERY_REQUIRED);
  assert.equal(
    onboardingStage(wallet, null, ONBOARDING_PROGRESS.NONE),
    ONBOARDING_STAGE.UNAVAILABLE,
  );
  assert.equal(wallet.fundingEnabled, false);
  assert.equal(wallet.backupVerified, false);
});

void test('a ready first-run wallet with no verified backup still needs backup', () => {
  assert.equal(
    onboardingStage(state(WALLET_STATUS.READY), null, ONBOARDING_PROGRESS.NONE),
    ONBOARDING_STAGE.BACKUP,
  );
});
