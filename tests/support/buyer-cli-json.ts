import assert from 'node:assert/strict';
import { spawnSync, type SpawnSyncReturns } from 'node:child_process';
import { rm } from 'node:fs/promises';
import type { TestContext } from 'node:test';

import { initializeBuyer } from '@gyblos/node/buyer-init';

import { answers, home, role } from './buyer-init';

const BIN = new URL('../../apps/node/src/bin.ts', import.meta.url).pathname;
const ROOT = new URL('../..', import.meta.url).pathname;

export function buyer(
  environment: Record<string, string>,
  args: readonly string[],
  extra: Record<string, string> = {},
): SpawnSyncReturns<string> {
  const directory = extra.HOME ?? environment.GYBLOS_HOME;
  return spawnSync(
    process.execPath,
    ['--import', 'tsx', BIN, 'buyer', ...args],
    {
      cwd: ROOT,
      env: {
        PATH: process.env.PATH,
        SystemRoot: process.env.SystemRoot,
        HOME: directory,
        USERPROFILE: directory,
        ...environment,
        ...extra,
      },
      encoding: 'utf8',
    },
  );
}

export async function configured(t: TestContext, open = false) {
  const fixture = await home();
  t.after(() => rm(fixture.directory, { recursive: true, force: true }));
  await initializeBuyer(
    open
      ? { ...answers(), sellerNodeId: '', sellerOwner: '', maxUsdc: '0.01' }
      : { ...answers(), maxUsdc: '0.01' },
    { environment: fixture.environment, prepareRole: async () => role() },
  );
  return fixture;
}

export function document(output: string): Record<string, unknown> {
  const parsed: unknown = JSON.parse(output);
  assert.ok(parsed !== null && typeof parsed === 'object');
  assert.equal((output.match(/"ok":/g) ?? []).length, 1, output);
  assert.equal((parsed as Record<string, unknown>).version, 1);
  return parsed as Record<string, unknown>;
}

export const payload = (output: string) =>
  document(output).data as Record<string, unknown>;

export const detailOf = (doc: Record<string, unknown>) =>
  doc.detail as Record<string, unknown>;
