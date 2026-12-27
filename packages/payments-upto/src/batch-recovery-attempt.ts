import { parseUptoWithdrawalAttempt } from 'x402-upto-metered';

import { controlObject } from '@gyblos/protocol/control-validation';

import type { BatchRecord } from './batch-session-types';
import { BATCH_BUYER_CHECKPOINTS } from './constants';

export function savedWithdrawal(pending: BatchRecord['pending']) {
  const saved = pending[BATCH_BUYER_CHECKPOINTS.WITHDRAWAL];
  if (!saved) return undefined;
  const { attempt, wire } = controlObject(JSON.parse(saved), [
    'attempt',
    'wire',
  ]);
  return { attempt: parseUptoWithdrawalAttempt(attempt), wire };
}
