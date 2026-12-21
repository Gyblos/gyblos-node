import { resolve } from 'node:path';

import { GROWTH_ERRORS } from './constants';
import { GrowthReportError } from './errors';
import type { D1Target } from './query';

export function parseGrowthArgs(argv: readonly string[]): D1Target {
  if (argv.length === 0) return { kind: 'remote' };
  const [flag, persistTo] = argv;
  if (
    argv.length === 2 &&
    flag === '--local' &&
    persistTo !== undefined &&
    persistTo !== '' &&
    !persistTo.startsWith('--')
  )
    return { kind: 'local', persistTo: resolve(persistTo) };
  throw new GrowthReportError(GROWTH_ERRORS.usage);
}
