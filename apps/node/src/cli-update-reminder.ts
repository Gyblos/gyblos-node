import { readFile, stat, writeFile } from 'node:fs/promises';

import { ENVIRONMENT_SWITCH, RUN_MODES, runMode } from '@gyblos/config';
import { homeLayout, type HomeRole } from '@gyblos/config/home';
import type { DiscoveryFetch } from '@gyblos/discovery-http';

import {
  latestRelease,
  newerVersion,
  UPDATE,
  updateAdvice,
} from './cli-update';
import { discoverySettings, homeEnvironmentOf } from './seller-home';

type Environment = Readonly<Record<string, string | undefined>>;

export interface ReminderSystem {
  fetch: DiscoveryFetch;
  now: () => number;
  platform: NodeJS.Platform;
  write: (text: string) => void;
}

async function cachedLatest(path: string, now: number) {
  try {
    const cached: unknown = JSON.parse(await readFile(path, 'utf8'));
    if (typeof cached !== 'object' || cached === null) return undefined;
    const { checkedAt, latest } = cached as Record<string, unknown>;
    if (typeof checkedAt !== 'number') return undefined;
    if (now - checkedAt < 0 || now - checkedAt >= UPDATE.checkIntervalMs)
      return undefined;
    return { latest: typeof latest === 'string' ? latest : undefined };
  } catch {
    return undefined;
  }
}

async function checkedLatest(
  path: string,
  system: ReminderSystem,
): Promise<string | undefined> {
  const now = system.now();
  const cached = await cachedLatest(path, now);
  if (cached) return cached.latest;
  const latest = await latestRelease(system.fetch);
  await writeFile(
    path,
    `${JSON.stringify({ checkedAt: now, latest })}\n`,
  ).catch(() => undefined);
  return latest;
}

export async function remindUpdate(
  role: HomeRole,
  environment: Environment,
  cwd: string,
  system: ReminderSystem,
) {
  try {
    const current = environment[UPDATE.versionEnv];
    if (!current || environment[UPDATE.switchEnv] === ENVIRONMENT_SWITCH.off)
      return;
    const layout = homeLayout(homeEnvironmentOf({ env: environment, cwd }));
    if (!(await stat(layout.root)).isDirectory()) return;
    const path = layout.files.updateCheck;
    const latest = await checkedLatest(path, system);
    if (!latest || !newerVersion(latest, current)) return;
    const mode = runMode(environment);
    const network =
      mode === RUN_MODES.CONTAINER
        ? (await discoverySettings({ env: environment, cwd }))?.network
        : undefined;
    system.write(
      `Update: ${updateAdvice(latest, current, environment, mode, system.platform, network, role)}\n`,
    );
  } catch {
    return;
  }
}
