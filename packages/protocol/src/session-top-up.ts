import type { BatchChannelCode } from './batch-channel-types';
import { batchBoundary, batchFail } from './batch-channel-validation';
import { SESSION_TOP_UP } from './batch/constants';
import {
  controlAddress,
  controlAtomic,
  controlObject,
} from './control-validation';

export { SESSION_TOP_UP } from './batch/constants';

export interface SessionTopUp {
  channelId: string;
  depositAtomic: string;
  amountAtomic: string;
  transaction: string;
}
export type SessionTopUpRequest = SessionTopUp & {
  version: typeof SESSION_TOP_UP.version;
};
export type SessionTopUpReply = { version: typeof SESSION_TOP_UP.version } & (
  { depositAtomic: string } | { error: { code: BatchChannelCode } }
);

function transactionOf(value: unknown) {
  if (typeof value !== 'string') return batchFail();
  const bytes = Buffer.from(value, 'base64');
  if (
    bytes.length === 0 ||
    bytes.length > SESSION_TOP_UP.transactionBytes ||
    bytes.toString('base64') !== value
  )
    return batchFail();
  return value;
}

export function parseSessionTopUpRequest(value: unknown): SessionTopUpRequest {
  return batchBoundary(() => {
    const row = controlObject(value, [
      'version',
      'channelId',
      'depositAtomic',
      'amountAtomic',
      'transaction',
    ]);
    if (row.version !== SESSION_TOP_UP.version) return batchFail();
    return {
      version: SESSION_TOP_UP.version,
      channelId: controlAddress(row.channelId),
      depositAtomic: controlAtomic(row.depositAtomic),
      amountAtomic: controlAtomic(row.amountAtomic),
      transaction: transactionOf(row.transaction),
    };
  });
}
