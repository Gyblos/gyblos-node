import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

import { parseGrowthArgs } from './args';
import { GROWTH_REPORT } from './constants';
import { GrowthReportError } from './errors';
import { readReferencePrices } from './reference-prices';
import { formatReport } from './report';
import { runGrowthReport } from './run';

try {
  const repoRoot = fileURLToPath(new URL('../../', import.meta.url));
  const report = runGrowthReport({
    env: process.env,
    now: Date.now(),
    repoRoot,
    target: parseGrowthArgs(process.argv.slice(2)),
    references: readReferencePrices(
      join(repoRoot, GROWTH_REPORT.referencePricesPath),
    ),
  });
  process.stdout.write(formatReport(report));
} catch (error) {
  process.stderr.write(
    `${error instanceof GrowthReportError ? error.message : 'The growth report failed.'}\n`,
  );
  process.exitCode = 1;
}
