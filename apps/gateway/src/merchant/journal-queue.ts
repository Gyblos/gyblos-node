import type { DatabaseSync } from 'node:sqlite';

import { ControlError } from '@gyblos/protocol/control-validation';
import {
  PaymentSessionError,
  SESSION_CODES,
} from '@gyblos/protocol/payment-session';

import { MERCHANT_BATCH } from './batch-constants';
import { JOURNAL_SETTINGS } from './journal-constants';
import { atomic } from './journal-store';

interface Work {
  apply: () => boolean;
  resolve: (applied: boolean) => void;
  reject: (error: PaymentSessionError) => void;
}
function unavailable() {
  return new PaymentSessionError(SESSION_CODES.UNAVAILABLE);
}
function applyOne(db: DatabaseSync, work: Work) {
  db.exec('SAVEPOINT operation');
  try {
    const applied = work.apply();
    db.exec('RELEASE operation');
    return applied;
  } catch (error) {
    if (
      !(error instanceof PaymentSessionError) &&
      !(error instanceof ControlError)
    )
      throw error;
    db.exec('ROLLBACK TO operation; RELEASE operation');
    return error instanceof PaymentSessionError
      ? error
      : new PaymentSessionError(SESSION_CODES.BINDING);
  }
}
function commit(db: DatabaseSync, group: Work[]) {
  try {
    const outcomes = atomic(db, () => group.map((work) => applyOne(db, work)));
    for (const [index, work] of group.entries()) {
      const outcome = outcomes[index];
      if (typeof outcome === 'boolean') work.resolve(outcome);
      else work.reject(outcome ?? unavailable());
    }
  } catch (error) {
    for (const work of group)
      work.reject(error instanceof PaymentSessionError ? error : unavailable());
  }
}
export function writeQueue(db: DatabaseSync) {
  let group: Work[] = [];
  let timer: ReturnType<typeof setTimeout> | undefined;
  function take() {
    const pending = group;
    group = [];
    if (timer !== undefined) clearTimeout(timer);
    timer = undefined;
    return pending;
  }
  function flush() {
    commit(db, take());
  }
  return {
    submit(apply: () => boolean) {
      return new Promise<boolean>((resolve, reject) => {
        if (!db.isOpen) return reject(unavailable());
        group.push({ apply, resolve, reject });
        if (group.length === MERCHANT_BATCH.maxLines) flush();
        else timer ??= setTimeout(flush, JOURNAL_SETTINGS.groupMs);
      });
    },
    cancel() {
      for (const work of take()) work.reject(unavailable());
    },
  };
}
