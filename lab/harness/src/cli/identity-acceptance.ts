// Runs only the isolated synthetic 8004/free acceptance scenario; accepts no operational arguments.
import { isMain } from '@gyblos/runtime';

import { ACCEPTANCE_CODES } from '../acceptance/constants';
import { AcceptanceError } from '../acceptance/errors';
import { runIdentityAcceptance } from '../acceptance/identity-run';
import { runAcceptanceCli } from './main';

export async function main(
  args = process.argv.slice(2),
  dependencies: {
    write?: (value: string) => void;
    run?: typeof runIdentityAcceptance;
  } = {},
) {
  return runAcceptanceCli(
    (signal) => {
      if (args.length)
        throw new AcceptanceError(ACCEPTANCE_CODES.INVALID_OPTIONS);
      return { signal };
    },
    dependencies.run ?? runIdentityAcceptance,
    dependencies,
  );
}
if (isMain(import.meta.url, process.argv[1])) process.exitCode = await main();
