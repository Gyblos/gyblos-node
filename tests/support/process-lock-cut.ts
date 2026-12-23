import { writeSync } from 'node:fs';
import files from 'node:fs/promises';
import { syncBuiltinESMExports } from 'node:module';

import { LOCK_HOLDERS, type LockHolder } from './lock-holders';
import { ROLE_SETUPS } from './role-setups';

const [holder = '', home, cut, links] = process.argv.slice(2);
if (!home) throw new Error('home missing');
const hold =
  ROLE_SETUPS[holder]?.(home) ??
  (await LOCK_HOLDERS[holder as LockHolder](home));

let step = 0;
const before = () => {
  step += 1;
  if (step !== Number(cut)) return;
  writeSync(process.stdout.fd, 'cut\n');
  process.kill(process.pid, 'SIGKILL');
};
const { link, open, rename, unlink, writeFile: whole } = files;
const probe = await open(import.meta.filename);
const handle = Object.getPrototypeOf(probe) as typeof probe;
await probe.close();
const { sync, writeFile } = handle;
handle.sync = function () {
  before();
  return sync.call(this);
};
handle.writeFile = function (...input) {
  before();
  return writeFile.apply(this, input);
};
files.open = (...input) => {
  before();
  return open(...input);
};
files.writeFile = async (...input) => {
  const [path, text, options] = input;
  if (typeof path !== 'string' || typeof options !== 'object')
    return whole(...input);
  before();
  const file = await open(path, options?.flag, options?.mode);
  try {
    await file.writeFile(String(text));
  } finally {
    await file.close();
  }
};
files.link = async (...input) => {
  before();
  if (links === 'no')
    throw Object.assign(new Error('no hard links'), { code: 'ENOTSUP' });
  return link(...input);
};
files.rename = (...input) => {
  before();
  return rename(...input);
};
files.unlink = (...input) => {
  before();
  return unlink(...input);
};
syncBuiltinESMExports();

await hold();
writeSync(process.stdout.fd, 'held\n');
process.kill(process.pid, 'SIGKILL');
