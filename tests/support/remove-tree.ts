import { rm } from 'node:fs/promises';
import { setTimeout as delay } from 'node:timers/promises';

export const REMOVE_TREE = {
  attempts: 10,
  delayMs: 300,
  lockCodes: ['EBUSY', 'EPERM', 'ENOTEMPTY'],
} as const;

type Remove = (
  path: string,
  options: { recursive: true; force: true },
) => Promise<void>;

const lockCode = (error: unknown) =>
  error instanceof Error &&
  'code' in error &&
  REMOVE_TREE.lockCodes.some((code) => code === error.code);

export async function removeTree(path: string, remove: Remove = rm) {
  for (let attempt = 1; ; attempt++) {
    try {
      return await remove(path, { recursive: true, force: true });
    } catch (error) {
      if (attempt >= REMOVE_TREE.attempts || !lockCode(error)) throw error;
      await delay(REMOVE_TREE.delayMs);
    }
  }
}
