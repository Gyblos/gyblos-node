import type { HomeRole } from '@gyblos/config/home';

import { helpRequest, helpUsage, type HelpRequest } from './cli-help';
import { jsonSuccess, stdoutOutput } from './cli-json';
import { UPDATE } from './cli-update';
import { CLI_JSON_FLAG, SELLER_STATUS, SELLER_UPDATE } from './constants';

export const ENTRY_COMMANDS = {
  SELLER: 'seller',
  START: 'start',
  SETUP: 'setup',
  TOKENIZER: 'tokenizer',
  VERSION: '--version',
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

async function answersOwnHelp(args: readonly string[]) {
  return (
    args[0] === ENTRY_COMMANDS.BUYER &&
    (await import('./buyer-entry')).isBuyerOwnHelp(args[1])
  );
}

async function printHelp(request: HelpRequest) {
  const usage =
    request.path[0] === ENTRY_COMMANDS.BUYER
      ? (await import('./buyer-entry')).USAGE
      : (await import('./cli')).USAGE;
  const text = helpUsage(usage, request.path);
  if (request.json) jsonSuccess(stdoutOutput(), { usage: text });
  else process.stdout.write(text);
}

function readerClosed(error: NodeJS.ErrnoException) {
  if (error.code !== 'EPIPE') throw error;
}

function outliveReader(stream: NodeJS.WriteStream) {
  if (!stream.listeners('error').includes(readerClosed))
    stream.on('error', readerClosed);
}

export async function run(
  args: readonly string[],
  environment: Readonly<Record<string, string | undefined>> = process.env,
) {
  outliveReader(process.stdout);
  outliveReader(process.stderr);
  const request = helpRequest(args);
  if (request && !(await answersOwnHelp(args))) return printHelp(request);
  const [command, ...rest] = args;
  if (!request) void remind(args, environment).catch(() => undefined);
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
