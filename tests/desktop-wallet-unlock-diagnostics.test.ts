import assert from 'node:assert/strict';
import { test } from 'node:test';

import {
  WALLET_DIAGNOSTIC_CODES,
  WALLET_DIAGNOSTIC_PHASES,
  WALLET_DIAGNOSTICS,
} from '@gyblos/desktop/wallet-constants';
import { walletFailure } from '@gyblos/desktop/wallet-diagnostics';
import type { DiagnosticRecord } from '@gyblos/runtime/diagnostics';

void test('a failed startup unlock is recorded under the unlock operation, not wallet creation', () => {
  const records: DiagnosticRecord[] = [];
  const report = walletFailure((record) => records.push(record));
  report(
    WALLET_DIAGNOSTIC_PHASES.READ,
    WALLET_DIAGNOSTIC_CODES.AUTO_UNLOCK_FAILED,
  );
  assert.equal(records.length, 1);
  const record = records[0]!;
  assert.equal(record.component, WALLET_DIAGNOSTICS.component);
  assert.equal(record.operation, 'unlock');
  assert.equal(record.phase, WALLET_DIAGNOSTIC_PHASES.READ);
  assert.equal(record.code, WALLET_DIAGNOSTIC_CODES.AUTO_UNLOCK_FAILED);
});

void test('a restore whose check cannot be recorded is reported under the restore operation', () => {
  const records: DiagnosticRecord[] = [];
  const report = walletFailure((record) => records.push(record));
  report(
    WALLET_DIAGNOSTIC_PHASES.VERIFY,
    WALLET_DIAGNOSTIC_CODES.BACKUP_RECORD_FAILED,
  );
  assert.equal(records.length, 1);
  assert.equal(records[0]?.operation, 'restore');
  assert.equal(records[0]?.phase, WALLET_DIAGNOSTIC_PHASES.VERIFY);
});
