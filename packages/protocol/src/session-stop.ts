import { batchBoundary, batchFail } from './batch-channel-validation';
import { SESSION_STOP } from './batch/constants';
import { CONTROL_LIMITS } from './constants';
import {
  controlAddress,
  controlHex,
  controlObject,
} from './control-validation';

export { SESSION_STOP } from './batch/constants';

export interface SessionStopTarget {
  channelId: string;
  requestId: string;
}
export type SessionStopRequest = SessionStopTarget & {
  version: typeof SESSION_STOP.version;
};
export interface SessionStopReply {
  version: typeof SESSION_STOP.version;
  stopped: boolean;
}

export function parseSessionStopRequest(value: unknown): SessionStopRequest {
  return batchBoundary(() => {
    const row = controlObject(value, ['version', 'channelId', 'requestId']);
    if (row.version !== SESSION_STOP.version) return batchFail();
    return {
      version: SESSION_STOP.version,
      channelId: controlAddress(row.channelId),
      requestId: controlHex(row.requestId, CONTROL_LIMITS.requestIdBytes),
    };
  });
}

export function parseSessionStopReply(value: unknown): SessionStopReply {
  return batchBoundary(() => {
    const row = controlObject(value, ['version', 'stopped']);
    if (
      row.version !== SESSION_STOP.version ||
      typeof row.stopped !== 'boolean'
    )
      return batchFail();
    return { version: SESSION_STOP.version, stopped: row.stopped };
  });
}
