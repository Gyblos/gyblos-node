// Local acceptance CLI: no config/home/index overrides, no paid commands, sanitized JSON only.
// Imports are inert; native endpoints and any explicitly selected real engine are created inside main.
import { isMain } from '@gyblos/runtime';

import { parseAcceptanceArgs } from '../acceptance/options';
import { runNodeDiscoveryAcceptance } from '../acceptance/run';
import { runAcceptanceCli } from './main';

export async function main(
  args = process.argv.slice(2),
  dependencies: {
    write?: (value: string) => void;
    run?: typeof runNodeDiscoveryAcceptance;
  } = {},
) {
  return runAcceptanceCli(
    (signal) => ({ ...parseAcceptanceArgs(args), signal }),
    dependencies.run ?? runNodeDiscoveryAcceptance,
    dependencies,
  );
}
if (isMain(import.meta.url, process.argv[1])) process.exitCode = await main();
