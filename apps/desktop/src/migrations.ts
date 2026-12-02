import { readdir, rm } from 'node:fs/promises';
import { isAbsolute, join } from 'node:path';

import { DESKTOP_ACTIVITY_FILES } from '@gyblos/config/home-desktop';
import { PROCESS_LOCK } from '@gyblos/runtime/constants';

const LEFTOVER_ARTIFACT =
  /^desktop-activity-v1\.(?:json\.[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\.tmp|lock\.[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\.stale)$/;

export async function removeDesktopActivityArtifacts(
  directory: string | undefined,
): Promise<void> {
  if (!directory || !isAbsolute(directory)) return;
  const entries = await readdir(directory).catch(() => [] as string[]);
  const known = new Set([
    DESKTOP_ACTIVITY_FILES.state,
    DESKTOP_ACTIVITY_FILES.lock,
    `${DESKTOP_ACTIVITY_FILES.lock}${PROCESS_LOCK.guardSuffix}`,
  ]);
  await Promise.all(
    entries
      .filter((entry) => known.has(entry) || LEFTOVER_ARTIFACT.test(entry))
      .map((entry) =>
        rm(join(directory, entry), { force: true }).then(
          () => undefined,
          () => undefined,
        ),
      ),
  );
}
