import { fileURLToPath } from 'node:url';

import { parseGrowthArgs } from './args';
import { GrowthReportError } from './errors';
import { formatReport } from './report';
import { runGrowthReport } from './run';

try {
  const report = runGrowthReport({
    env: process.env,
    now: Date.now(),
    repoRoot: fileURLToPath(new URL('../../', import.meta.url)),
    target: parseGrowthArgs(process.argv.slice(2)),
  });
  process.stdout.write(formatReport(report));
} catch (error) {
  process.stderr.write(
    `${error instanceof GrowthReportError ? error.message : 'The growth report failed.'}\n`,
  );
  process.exitCode = 1;
}
