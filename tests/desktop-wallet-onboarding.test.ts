import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import test from 'node:test';

import {
  backupPending,
  ONBOARDING_MARKER,
  ONBOARDING_PROGRESS,
  ONBOARDING_STAGE,
  onboardingStage,
} from '@gyblos/desktop/onboarding-state';
import { parseWalletSummary, WALLET_STATUS } from '@gyblos/desktop/wallet';

const ADDRESS = '11111111111111111111111111111111';
const wallet = (status: string, backupVerified = false) =>
  parseWalletSummary({
    status,
    address: status === WALLET_STATUS.READY ? ADDRESS : null,
    backupVerified: status === WALLET_STATUS.READY && backupVerified,
    fundingEnabled: false,
  });
const locked = wallet(WALLET_STATUS.LOCKED);
const unverified = wallet(WALLET_STATUS.READY);
const verified = wallet(WALLET_STATUS.READY, true);

void test('a profile without a marker stays gated until its wallet is set up and backed up', () => {
  const none = ONBOARDING_PROGRESS.NONE;
  assert.equal(onboardingStage(locked, null, none), ONBOARDING_STAGE.SETUP);
  assert.equal(
    onboardingStage(wallet(WALLET_STATUS.LOADING), null, none),
    ONBOARDING_STAGE.LOADING,
  );
  assert.equal(
    onboardingStage(unverified, null, none),
    ONBOARDING_STAGE.BACKUP,
  );
  for (const status of [
    WALLET_STATUS.UNAVAILABLE,
    WALLET_STATUS.RECOVERY_REQUIRED,
  ])
    assert.equal(
      onboardingStage(wallet(status), null, none),
      ONBOARDING_STAGE.UNAVAILABLE,
    );
});

void test('a verified backup opens the app, after showing the result when verified in the gate', () => {
  assert.equal(
    onboardingStage(verified, null, ONBOARDING_PROGRESS.NONE),
    ONBOARDING_STAGE.OPEN,
  );
  assert.equal(
    onboardingStage(verified, null, ONBOARDING_PROGRESS.VERIFIED),
    ONBOARDING_STAGE.DONE,
  );
  assert.equal(
    onboardingStage(
      verified,
      ONBOARDING_MARKER.VERIFIED,
      ONBOARDING_PROGRESS.VERIFIED,
    ),
    ONBOARDING_STAGE.DONE,
  );
});

void test('restore is offered in the gate and a successful restore opens the app', () => {
  assert.equal(
    onboardingStage(locked, null, ONBOARDING_PROGRESS.RESTORE),
    ONBOARDING_STAGE.RESTORE,
  );
  assert.equal(
    onboardingStage(unverified, null, ONBOARDING_PROGRESS.RESTORED),
    ONBOARDING_STAGE.RESTORED,
  );
});

void test('a stored marker opens the app without unlocking the wallet', () => {
  for (const marker of Object.values(ONBOARDING_MARKER))
    assert.equal(
      onboardingStage(locked, marker, ONBOARDING_PROGRESS.NONE),
      ONBOARDING_STAGE.OPEN,
    );
});

void test('after a skip or restore, the backup reminder shows until the backup is verified', () => {
  assert.equal(backupPending(locked, null), false);
  assert.equal(backupPending(locked, ONBOARDING_MARKER.VERIFIED), false);
  for (const marker of [
    ONBOARDING_MARKER.SKIPPED,
    ONBOARDING_MARKER.RESTORED,
  ]) {
    assert.equal(backupPending(locked, marker), true);
    assert.equal(backupPending(unverified, marker), true);
    assert.equal(backupPending(verified, marker), false);
  }
});

void test('an unverified ready wallet shows the backup reminder even after an earlier wallet was verified', () => {
  assert.equal(backupPending(unverified, ONBOARDING_MARKER.VERIFIED), true);
  assert.equal(backupPending(verified, ONBOARDING_MARKER.VERIFIED), false);
  assert.equal(backupPending(locked, ONBOARDING_MARKER.VERIFIED), false);
});

void test('a confirmed skip leaves funding and paid sellers open and keeps a backup reminder', async () => {
  const source = (file: string) =>
    readFile(new URL('../apps/desktop/src/' + file, import.meta.url), 'utf8');
  const app = await source('desktop-app.tsx');
  const gate = await source('ui/WalletOnboarding.tsx');
  assert.doesNotMatch(app, /BACKUP_REQUIRED|BackupRequired|requireBackup/);
  assert.match(app, /pendingBackup && \(\s*<BackupReminder/);
  assert.doesNotMatch(gate, /stay\s+locked/);
  assert.doesNotMatch(await source('x402-host.ts'), /Back up the paying/);
});
