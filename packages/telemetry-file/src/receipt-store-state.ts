// Holds one explicit store lifecycle; no process-global collector state, paths or timers.
import type { FileHandle } from 'node:fs/promises';

import type { PrivateFreeReceipt } from '@gyblos/core/receipt-collector';
import type { ProcessLock } from '@gyblos/runtime/private-file';

import type { ReceiptFileOptions } from './receipt-store-types';

export type ReceiptFileSettings = Required<ReceiptFileOptions>;
export interface ReceiptSnapshotState {
  settings: ReceiptFileSettings;
  parent: FileHandle;
  lock: ProcessLock;
  text: string;
  broken: boolean;
}

export interface ReceiptFileState extends ReceiptSnapshotState {
  entries: PrivateFreeReceipt[];
  tail: Promise<void>;
  pending: number;
  closed: boolean;
}
