import files from 'node:fs/promises';
import { syncBuiltinESMExports } from 'node:module';

import { LOCK_HOLDERS, type LockHolder } from './lock-holders';

const [holder, home, cut] = process.argv.slice(2);
if (!home) throw new Error('home missing');
const hold = await LOCK_HOLDERS[holder as LockHolder](home);

let step = 0;
const before = () => {
  step += 1;
  if (step === Number(cut)) process.kill(process.pid, 'SIGKILL');
};
const { link, open, rename, unlink } = files;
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
files.link = (...input) => {
  before();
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
process.stdout.write('held\n', () => process.kill(process.pid, 'SIGKILL'));
