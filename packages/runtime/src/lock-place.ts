import { execFile } from 'node:child_process';
import { createHash } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { promisify } from 'node:util';

import { PROCESS_LOCK } from './constants';

export interface LockPlace {
  machine?: string;
  boot?: string;
  hardware: boolean;
}
interface Recorded {
  host: string;
  machine?: unknown;
  boot?: unknown;
}
type Here = LockPlace & { host: string };

export interface PlaceTools {
  platform: NodeJS.Platform;
  run: (file: string, args: readonly string[]) => Promise<string>;
  read: (path: string) => Promise<string>;
}

const execute = promisify(execFile);
const hostTools: PlaceTools = {
  platform: process.platform,
  run: async (file, args) =>
    (
      await execute(file, args, {
        encoding: 'utf8',
        timeout: PROCESS_LOCK.placeReadMs,
      })
    ).stdout,
  read: (path) => readFile(path, 'utf8'),
};

const known = (text: Promise<string>) =>
  text.then(
    (value) => value.trim() || undefined,
    () => undefined,
  );

async function readPlace({ platform, run, read }: PlaceTools) {
  if (platform === 'darwin')
    return [
      known(
        run('/usr/sbin/ioreg', ['-rd1', '-c', 'IOPlatformExpertDevice']).then(
          (text) => /"IOPlatformUUID" = "([^"]+)"/.exec(text)?.[1] ?? '',
        ),
      ),
      known(run('/usr/sbin/sysctl', ['-n', 'kern.bootsessionuuid'])),
    ];
  if (platform === 'linux')
    return [
      known(read('/etc/machine-id')),
      known(read('/proc/sys/kernel/random/boot_id')),
    ];
  return [];
}

export async function lockPlace(
  tools: PlaceTools = hostTools,
): Promise<LockPlace> {
  const [identity, boot] = await Promise.all(await readPlace(tools));
  return {
    hardware: tools.platform === 'darwin',
    ...(identity && {
      machine: createHash('sha256')
        .update(`gyblos-lock:${identity}`)
        .digest('hex'),
    }),
    ...(boot && { boot }),
  };
}

const sameMachine = (owner: Recorded, here: Here) =>
  here.machine !== undefined && owner.machine === here.machine;

export function samePlace(owner: Recorded, here: Here) {
  return (
    owner.host === here.host || (here.hardware && sameMachine(owner, here))
  );
}

export function restartedSince(owner: Recorded, here: Here) {
  return (
    sameMachine(owner, here) &&
    typeof owner.boot === 'string' &&
    here.boot !== undefined &&
    owner.boot !== here.boot
  );
}
