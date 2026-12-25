import { readFileSync, rmSync, writeFileSync } from 'node:fs';
import filesystem from 'node:fs/promises';
import { syncBuiltinESMExports } from 'node:module';
import { basename } from 'node:path';

const PAYMENT_FILES: readonly string[] = [
  'batch-pool-v1.json',
  'batch-session-v1.json',
];

export function killAtWrite(plan: string, write: number) {
  writeFileSync(plan, String(write));
}

function writesLeft(plan: string) {
  try {
    return Number(readFileSync(plan, 'utf8'));
  } catch {
    return undefined;
  }
}

export function installKillAtWrite(plan: string) {
  const { rename } = filesystem;
  filesystem.rename = async (...args) => {
    const left = PAYMENT_FILES.includes(basename(String(args[1])))
      ? writesLeft(plan)
      : undefined;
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
