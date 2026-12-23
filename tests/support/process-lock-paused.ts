import { writeSync } from 'node:fs';
import files from 'node:fs/promises';
import { syncBuiltinESMExports } from 'node:module';

import { acquireProcessLock } from '@gyblos/runtime/private-file';

import type { LockStop } from './paused-lock';

const [path = '', stops = '[]'] = process.argv.slice(2);
const pending: LockStop[] = JSON.parse(stops);
const say = (text: string) => writeSync(process.stdout.fd, `${text}\n`);
const resumed = () =>
  new Promise<void>((resolve) => process.stdin.once('data', () => resolve()));
process.stdin.once('end', () => process.exit());

async function stop(call: LockStop['call'], target: unknown) {
  const found = pending.find(
    (next) => next.call === call && String(target).endsWith(next.suffix),
  );
  if (!found) return;
  found.after -= 1;
  if (found.after > 0) return;
  pending.splice(pending.indexOf(found), 1);
  say('paused');
  await resumed();
  if (found.error)
    throw Object.assign(new Error(found.error), { code: found.error });
}

const { lstat, rename } = files;
files.lstat = new Proxy(lstat, {
  apply: async (target, self, input: Parameters<typeof lstat>) => {
    await stop('lstat', input[0]);
    return Reflect.apply(target, self, input);
  },
});
files.rename = async (...input) => {
  await stop('rename', input[0]);
  return rename(...input);
};
syncBuiltinESMExports();

const lock = await acquireProcessLock(path).catch(() => undefined);
say(lock ? 'held' : 'refused');
await resumed();
say(
  (await lock?.verify().then(
    () => 'kept',
    () => 'lost',
  )) ?? 'none',
);
process.exit();
