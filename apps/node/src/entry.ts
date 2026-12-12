// Routes the one seller entry point (bin.ts) for every way the seller runs: `pnpm gyblos` from a checkout,
// the seller image's entrypoint and the packaged release's launcher. `start` runs the daemon, `setup`
// provisions the role, `tokenizer` prepares the pinned tokenizer, `service-run` supervises the daemon for
// the Windows service and `--version` prints the release;
// everything else is the `gyblos` command.
import type { HomeRole } from '@gyblos/config/home';

import { UPDATE } from './cli-update';
import { CLI_JSON_FLAG, SELLER_STATUS, SELLER_UPDATE } from './constants';

export const ENTRY_COMMANDS = {
  SELLER: 'seller',
  START: 'start',
  SETUP: 'setup',
  TOKENIZER: 'tokenizer',
  VERSION: '--version',
  // The Windows service's supervisor; the scheduled task runs it, not the seller.
  SERVICE_RUN: 'service-run',
  BUYER: 'buyer',
} as const;

export async function reminderRole(
  args: readonly string[],
): Promise<HomeRole | undefined> {
  const [group, command] = args;
  if (group === ENTRY_COMMANDS.BUYER)
    return (await import('./buyer-entry')).isBuyerUpdate(command)
      ? undefined
      : 'buyer';
  if (group !== ENTRY_COMMANDS.SELLER) return undefined;
  const skipped: readonly (string | undefined)[] = [
    ENTRY_COMMANDS.START,
    SELLER_STATUS,
    SELLER_UPDATE,
  ];
  return skipped.includes(command) ? undefined : 'seller';
}

async function remind(
  args: readonly string[],
  environment: Readonly<Record<string, string | undefined>>,
) {
  if (!environment[UPDATE.versionEnv]) return;
  const role = await reminderRole(args);
  if (!role) return;
  const { remindUpdate } = await import('./cli-update-reminder');
  await remindUpdate(role, environment, process.cwd(), {
    fetch: (input, init) => fetch(input, init),
    now: () => Date.now(),
    platform: process.platform,
    write: (text) => process.stderr.write(text),
  });
}

async function usage(args: readonly string[]) {
  return (await import('./cli')).main([...args]);
}

export async function run(
  args: readonly string[],
  environment: Readonly<Record<string, string | undefined>> = process.env,
) {
  const [command, ...rest] = args;
  void remind(args, environment).catch(() => undefined);
  switch (command) {
    // Each command loads only its own modules, so the long-running daemon never loads the CLI.
    case ENTRY_COMMANDS.SELLER:
      if (rest[0] !== ENTRY_COMMANDS.START) return usage(args);
      if (rest.length > 1) return usage(args);
      return (await import('./daemon')).start();
    case ENTRY_COMMANDS.SETUP:
      return (await import('./setup')).main(rest);
    case ENTRY_COMMANDS.TOKENIZER: {
      if (rest.some((word) => word !== CLI_JSON_FLAG) || rest.length > 1)
        return usage(args);
      const code = await (await import('./tokenizer')).main(rest);
      if (typeof code === 'number') process.exitCode = code;
      return;
    }
    case ENTRY_COMMANDS.SERVICE_RUN:
      process.exitCode = await (await import('./service-run')).serviceRun(rest);
      return;
    case ENTRY_COMMANDS.BUYER: {
      const code = await (await import('./buyer-entry')).run(rest);
      if (code !== undefined) process.exitCode = code;
      return;
    }
    case ENTRY_COMMANDS.VERSION:
      if (rest.length) return usage(args);
      // Releases carry their version; a checkout has none.
      process.stdout.write(`${environment[UPDATE.versionEnv] || 'source'}\n`);
      return;
    default:
      return usage(args);
  }
}
