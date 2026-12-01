import { randomUUID } from 'node:crypto';
import { constants } from 'node:fs';
import { link, lstat, open, rename, rm } from 'node:fs/promises';

import { FILE_MODES } from '@gyblos/config';

import { BUYER_DISCOVERY, BUYER_SELECTION_CODES } from './constants';
import { BuyerSelectionError } from './selection-config';

export async function acquireLock(lock: string) {
  for (let attempts = 0; ; attempts += 1) {
    try {
      return await open(lock, 'wx', FILE_MODES.privateFile);
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'EEXIST' || attempts > 0)
        throw error;
    }
    const claim = `${lock}.${randomUUID()}.claim`;
    try {
      await rename(lock, claim);
    } catch {
      continue;
    }
    const info = await lstat(claim);
    if (Date.now() - info.mtimeMs < BUYER_DISCOVERY.lockStaleMs) {
      await link(claim, lock).catch(() => undefined);
      await rm(claim, { force: true });
      throw new BuyerSelectionError(BUYER_SELECTION_CODES.DISCOVERY_STATE);
    }
    await rm(claim, { force: true });
  }
}

export async function releaseLock(
  handle: Awaited<ReturnType<typeof acquireLock>> | undefined,
  lock: string,
) {
  if (!handle) return;
  const held = await handle.stat();
  const onDisk = await lstat(lock).catch(() => undefined);
  await handle.close();
  if (onDisk && onDisk.dev === held.dev && onDisk.ino === held.ino)
    await rm(lock);
}
