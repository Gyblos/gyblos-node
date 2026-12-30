import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import files from 'node:fs/promises';
import { join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';

import { BATCH_POOL_FILES } from '@gyblos/config/home-payments';

const SLOW_JOURNAL = 'slow-journal';
const WRITING = 'slow-journal-writing';

export const slowJournal = (root: string, ms: number) =>
  files.writeFile(join(root, SLOW_JOURNAL), String(ms));

export const journalWriting = (root: string) => existsSync(join(root, WRITING));

function waitMs(root: string) {
  try {
    return Number(readFileSync(join(root, SLOW_JOURNAL), 'utf8'));
  } catch {
    return 0;
  }
}

export function slowDisk(root: string) {
  const rename = files.rename.bind(files);
  files.rename = async (from, to) => {
    await rename(from, to);
    if (!String(to).endsWith(BATCH_POOL_FILES.state)) return;
    const ms = waitMs(root);
    if (ms <= 0 || !readFileSync(to, 'utf8').includes('"ready":false')) return;
    writeFileSync(join(root, WRITING), '');
    await delay(ms);
  };
}
