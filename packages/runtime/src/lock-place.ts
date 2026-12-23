import { execFile } from 'node:child_process';
import { createHash } from 'node:crypto';
import { promisify } from 'node:util';

import { PROCESS_LOCK } from './constants';

export interface LockPlace {
  machine?: string;
  boot?: string;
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
}

const PHYSICAL = '0';
const IDENTIFIER = /"IOPlatformUUID" = "([^"]*[1-9A-F][^"]*)"/i;

const execute = promisify(execFile);
const hostTools: PlaceTools = {
  platform: process.platform,
  run: async (file, args) =>
    (
      await execute(file, args, {
        encoding: 'utf8',
        timeout: PROCESS_LOCK.placeReadMs,
        killSignal: 'SIGKILL',
      })
    ).stdout,
};

export async function lockPlace({
  platform,
  run,
}: PlaceTools = hostTools): Promise<LockPlace> {
  if (platform !== 'darwin') return {};
  try {
    const [kernel, hardware] = await Promise.all([
      run('/usr/sbin/sysctl', [
        '-n',
        'kern.hv_vmm_present',
        'kern.bootsessionuuid',
      ]),
      run('/usr/sbin/ioreg', ['-rd1', '-c', 'IOPlatformExpertDevice']),
    ]);
    const [virtual, boot] = kernel.split('\n').map((line) => line.trim());
    const identifier = IDENTIFIER.exec(hardware)?.[1];
    if (virtual !== PHYSICAL || !boot || !identifier) return {};
    return {
      machine: createHash('sha256')
        .update(`gyblos-lock:${identifier}`)
        .digest('hex'),
      boot,
    };
  } catch {
    return {};
  }
}

const sameMachine = (owner: Recorded, here: Here) =>
  here.machine !== undefined && owner.machine === here.machine;

export function samePlace(owner: Recorded, here: Here) {
  return here.machine !== undefined && typeof owner.machine === 'string'
    ? owner.machine === here.machine
    : owner.host === here.host;
}

export function restartedSince(owner: Recorded, here: Here) {
  return (
    sameMachine(owner, here) &&
    typeof owner.boot === 'string' &&
    here.boot !== undefined &&
    owner.boot !== here.boot
  );
}
