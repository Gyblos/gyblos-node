import { join } from 'node:path';

import { ENVIRONMENT_SWITCH, NODE_ENVIRONMENT } from './environment';
import { homeLayout, type HomeEnvironment } from './home';

const REPORT = {
  directory: 'analytics',
  cli: 'cli.json',
  desktop: 'desktop.json',
  bytes: 4096,
} as const;
export function localAnalyticsReport(
  environment: HomeEnvironment,
  desktopProfile?: string,
) {
  const flag =
    desktopProfile === undefined
      ? NODE_ENVIRONMENT.cliAnalytics
      : NODE_ENVIRONMENT.desktopAnalytics;
  const enabled = () => environment[flag] === ENVIRONMENT_SWITCH.on;
  if (!enabled() || desktopProfile === '') return;
  const directory = join(
    desktopProfile ?? homeLayout(environment).root,
    REPORT.directory,
  );
  const file = join(
    directory,
    desktopProfile === undefined ? REPORT.cli : REPORT.desktop,
  );
  return { directory, file, enabled, bytes: REPORT.bytes };
}
