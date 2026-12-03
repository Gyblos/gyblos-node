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
  requested?: true;
  halted?: true;
  done?: true;
}
export type RecoveryIntents = Record<string, RecoveryIntent>;

function parseIntent(value: unknown): RecoveryIntent {
  const present = (key: string) =>
    value !== null && typeof value === 'object' && Object.hasOwn(value, key);
  const row = controlObject(value, [
    'startedAt',
    ...['readyAt', 'signature', 'requested', 'halted', 'done'].filter(present),
  ]);
  if (
    (row.signature !== undefined &&
      (typeof row.signature !== 'string' || !x402Signature(row.signature))) ||
    (row.requested !== undefined && row.requested !== true) ||
    (row.halted !== undefined && row.halted !== true) ||
    (row.done !== undefined && row.done !== true)
  )
    throw new Error('Invalid recovery intent');
  return {
    startedAt: controlInteger(row.startedAt, 1),
    ...(row.readyAt !== undefined && {
      readyAt: controlInteger(row.readyAt, 1),
    }),
    ...(typeof row.signature === 'string' && { signature: row.signature }),
    ...(row.requested === true && { requested: true as const }),
    ...(row.halted === true && { halted: true as const }),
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
function pruned(
  intents: RecoveryIntents,
  live: ReadonlySet<string> | null,
): RecoveryIntents {
  return Object.fromEntries(
    Object.entries(intents).filter(
      ([channelId, intent]) => !intent.done || !live || live.has(channelId),
    ),
  );
}
export function recoveryIntentStore(
  profile: string,
  live: () => Promise<ReadonlySet<string>>,
) {
  const path = desktopRecoveryPaths(profile).state;
  let queue: Promise<unknown> = Promise.resolve();
  async function read(): Promise<RecoveryIntents> {
    const text = await readPrivateFile(path, DESKTOP_RECOVERY.MAX_BYTES);
    return text === undefined ? {} : parseRecoveryIntents(JSON.parse(text));
  }
  return {
    read,
    update(channelId: string, intent: RecoveryIntent | null) {
      const next = queue.then(async () => {
        const { [channelId]: _previous, ...current } = pruned(
          await read(),
          await live().catch(() => null),
        );
        const updated = parseRecoveryIntents({
          ...current,
          ...(intent && { [channelId]: intent }),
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
