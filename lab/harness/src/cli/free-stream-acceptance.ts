// Synthetic-only acceptance CLI. No endpoint/home/engine options; errors and reports are sanitized.
import { isMain } from '@gyblos/runtime';

import { ACCEPTANCE_CODES } from '../acceptance/constants';
import { AcceptanceError } from '../acceptance/errors';
import { runFreeStreamAcceptance } from '../acceptance/free-stream-run';
import { runAcceptanceCli } from './main';

export async function main(
  args = process.argv.slice(2),
  dependencies: {
    write?: (value: string) => void;
    run?: typeof runFreeStreamAcceptance;
  } = {},
) {
  return runAcceptanceCli(
    (signal) => {
      if (args.length)
        throw new AcceptanceError(ACCEPTANCE_CODES.INVALID_OPTIONS);
      return { signal };
    },
    dependencies.run ?? runFreeStreamAcceptance,
    dependencies,
  );
}
if (isMain(import.meta.url, process.argv[1])) process.exitCode = await main();
