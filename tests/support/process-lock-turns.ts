import { constants } from 'node:fs';
import files from 'node:fs/promises';
import { syncBuiltinESMExports } from 'node:module';

import { acquireProcessLock } from '@gyblos/runtime/private-file';

import type { TurnAnswer, TurnOrder } from './lock-turns';

const orders: TurnOrder[] = [];
let wake = () => {};
process.on('message', (order: TurnOrder) => {
  orders.push(order);
  wake();
});
process.once('disconnect', () => process.exit());
const answer = (value: TurnAnswer) => process.send?.(value);
async function next() {
  while (!orders.length)
    await new Promise<void>((resolve) => {
      wake = resolve;
    });
  return orders.shift()!;
}
let contended = '';
async function turn(path: unknown = contended) {
  if (!contended || !String(path).startsWith(contended)) return;
  if (/\.(?:tmp|stale)$/.test(String(path))) return;
  answer('turn');
  await next();
}

const { link, open, rename, unlink } = files;
files.open = async (...input) => {
  if (typeof input[1] === 'number' && input[1] & constants.O_CREAT)
    await turn(input[0]);
  return open(...input);
};
files.link = async (...input) => {
  await turn(input[1]);
  if (process.env.LOCK_TEST_LINKS === 'no')
    throw Object.assign(new Error('no hard links'), { code: 'ENOTSUP' });
  return link(...input);
};
files.rename = async (...input) => {
  await turn(input[0]);
  return rename(...input);
};
files.unlink = async (...input) => {
  await turn(input[0]);
  return unlink(...input);
};
syncBuiltinESMExports();

for (;;) {
  const { path, attempts } = await next();
  contended = path;
  for (let attempt = 0; attempt < attempts; attempt += 1) {
    const lock = await acquireProcessLock(path).catch(() => undefined);
    if (!lock) continue;
    answer('held');
    await turn();
    answer('releasing');
    await lock.release().catch(() => answer('lost'));
  }
  answer('done');
}
