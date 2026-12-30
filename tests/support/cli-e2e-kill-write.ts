import { readFileSync, rmSync, writeFileSync } from 'node:fs';
import filesystem from 'node:fs/promises';
import { syncBuiltinESMExports } from 'node:module';
import { basename } from 'node:path';

import {
  BATCH_POOL_FILES,
  BATCH_SESSION_FILES,
} from '@gyblos/config/home-payments';
import { P2P_ROLES, type P2PRole } from '@gyblos/protocol/constants';

const PAYMENT_FILES: readonly string[] = [
  BATCH_POOL_FILES.state,
  BATCH_SESSION_FILES.state,
];

const linkedBy = (role: string | undefined, file: string) =>
  `linked ${role} ${file}`;

export function killAtWrite(plan: string, write: number) {
  writeFileSync(plan, String(write));
}

export function killAfterLink(
  plan: string,
  role: P2PRole = P2P_ROLES.BUYER,
  file: string = BATCH_SESSION_FILES.state,
) {
  writeFileSync(plan, linkedBy(role, file));
}

function planned(plan: string) {
  try {
    return readFileSync(plan, 'utf8');
  } catch {
    return undefined;
  }
}

function writesLeft(plan: string) {
  const left = Number(planned(plan));
  return Number.isNaN(left) ? undefined : left;
}

export function installKillAtWrite(plan: string) {
  const { link, rename } = filesystem;
  filesystem.link = async (...args) => {
    await link(...args);
    const file = basename(String(args[1]));
    if (planned(plan) !== linkedBy(process.argv[2], file)) return;
    rmSync(plan);
    process.kill(process.pid, 'SIGKILL');
    return new Promise(() => {});
  };
  filesystem.rename = async (...args) => {
    const counted =
      process.argv[2] === P2P_ROLES.BUYER &&
      PAYMENT_FILES.includes(basename(String(args[1])));
    const left = counted ? writesLeft(plan) : undefined;
    if (left === 0) {
      rmSync(plan);
      process.kill(process.pid, 'SIGKILL');
      return new Promise(() => {});
    }
    if (left !== undefined) killAtWrite(plan, left - 1);
    return rename(...args);
  };
  syncBuiltinESMExports();
}
