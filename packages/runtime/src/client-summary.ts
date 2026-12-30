import type { HomeEnvironment } from '@gyblos/config/home';
import { localAnalyticsReport } from '@gyblos/config/home-analytics';

import { ensurePrivateDirectory, writePrivateFile } from './private-file';

type Counters = Readonly<Record<string, number | null>>;
type Summary = Readonly<Record<string, number | null | Counters>>;

export function clientSummarySink(
  environment: HomeEnvironment,
  desktopProfile?: string,
) {
  const report = localAnalyticsReport(environment, desktopProfile);
  if (!report) return;
  return {
    enabled: report.enabled,
    now: () => performance.now(),
    async save(summary: Summary) {
      if (!report.enabled()) return;
      await ensurePrivateDirectory(report.directory);
      if (report.enabled())
        await writePrivateFile(
          report.file,
          JSON.stringify(summary),
          report.bytes,
        );
    },
  };
}
