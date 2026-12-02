import { desktopRecoveryPaths } from '@gyblos/config/home-desktop';
import {
  controlAddress,
  controlInteger,
  controlObject,
} from '@gyblos/protocol/control-validation';
import {
  readPrivateFile,
  writePrivateFile,
} from '@gyblos/runtime/private-file';

import { RECOVERY_LIMITS } from '../recovery-model';
import { x402Signature } from '../x402-model';
import { DESKTOP_RECOVERY } from './constants';

export interface RecoveryIntent {
  startedAt: number;
  readyAt?: number;
  signature?: string;
  done?: true;
}
export type RecoveryIntents = Record<string, RecoveryIntent>;

function parseIntent(value: unknown): RecoveryIntent {
  const present = (key: string) =>
    value !== null && typeof value === 'object' && Object.hasOwn(value, key);
  const row = controlObject(value, [
    'startedAt',
    ...['readyAt', 'signature', 'done'].filter(present),
  ]);
  if (
    (row.signature !== undefined &&
      (typeof row.signature !== 'string' || !x402Signature(row.signature))) ||
    (row.done !== undefined && row.done !== true)
  )
    throw new Error('Invalid recovery intent');
  return {
    startedAt: controlInteger(row.startedAt, 1),
    ...(row.readyAt !== undefined && {
      readyAt: controlInteger(row.readyAt, 1),
    }),
    ...(typeof row.signature === 'string' && { signature: row.signature }),
    ...(row.done === true && { done: true as const }),
  };
}
export function parseRecoveryIntents(value: unknown): RecoveryIntents {
  if (!value || typeof value !== 'object' || Array.isArray(value))
    throw new Error('Invalid recovery intents');
  const entries = Object.entries(value);
  if (entries.length > RECOVERY_LIMITS.maxChannels)
    throw new Error('Invalid recovery intents');
  return Object.fromEntries(
    entries.map(([channelId, intent]) => [
      controlAddress(channelId),
      parseIntent(intent),
    ]),
  );
}
export function recoveryIntentStore(profile: string) {
  const path = desktopRecoveryPaths(profile).state;
  let queue: Promise<unknown> = Promise.resolve();
  async function read(): Promise<RecoveryIntents> {
    const text = await readPrivateFile(path, DESKTOP_RECOVERY.MAX_BYTES);
    return text === undefined ? {} : parseRecoveryIntents(JSON.parse(text));
  }
  return {
    read,
    update(channelId: string, intent: RecoveryIntent) {
      const next = queue.then(async () => {
        const current = await read();
        const updated = parseRecoveryIntents({
          ...current,
          [channelId]: intent,
        });
        await writePrivateFile(
          path,
          JSON.stringify(updated) + '\n',
          DESKTOP_RECOVERY.MAX_BYTES,
        );
      });
      queue = next.catch(() => {});
      return next;
    },
  };
}
