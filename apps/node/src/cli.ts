import { resolve } from 'node:path';
import { parseArgs } from 'node:util';

import type { DiscoveryFetch } from '@gyblos/discovery-http';
import type { GenesisReader } from '@gyblos/node/chain-payments';
import {
  NODE_CONFIG_FILENAME,
  SELLER_TRANSPORT_MODES,
} from '@gyblos/node/constants';
import type { DoctorProbes } from '@gyblos/node/seller-doctor';

import { CLI_FAILURE_CODES } from './cli-constants';
import type { CliContext } from './cli-context';
import { doctor } from './cli-doctor';
import { initCommand, terminalPrompt, type Prompt } from './cli-init';
import { jsonFailure, jsonRequested } from './cli-json';
import { logsCommand } from './cli-logs';
import { promoCommand, writeStdout } from './cli-promo';
import { registerCommand, type FundsWait } from './cli-register';
import { rpcCommand } from './cli-rpc';
import { updateCommand } from './cli-self-update';
import { nameCommand } from './cli-seller-name';
import { serviceCommand, type ServiceSystem } from './cli-service';
import { statusCommand } from './cli-status';
import { validate } from './cli-validate';
import { verifyCommand, type VerifyOptions } from './cli-verify-github';
import {
  CLI_COMMANDS,
  CONFIG_COMMANDS,
  EXIT,
  SELLER_COMMANDS,
  SELLER_PROMO,
  SELLER_STATUS,
  SELLER_UPDATE,
} from './constants';
import { ENTRY_COMMANDS } from './entry';
import type { StatusSystem } from './status-system';

export type { CliContext } from './cli-context';

// `seller init`'s flags, declared once for parsing and for refusing them on other commands.
export const USAGE = `Usage: gyblos <command> [options]\n\nSet up:\n  gyblos seller init [--engine ollama|openai|anthropic] [--url <url>] [--model <id>] [--upstream-model <name>] [--context-tokens <n>] [--thinking <switch>] [--max-concurrent-requests <n>] [--api-key-env <NAME>|none] [--daily-cap <n>] [--per-buyer-cap <n>] [--transport ${Object.values(SELLER_TRANSPORT_MODES).join('|')}] [--https-origin <origin>] [--https-bind <ip:port>] [--network mainnet|devnet] [--publish|--no-publish] [--force] [--json]\n  gyblos setup --role buyer|seller --mint <mint>\n  gyblos seller rpc [set|reset] [--json]   (the Solana RPC; set asks on a terminal, or takes GYBLOS_RPC_URL in scripts)\n  gyblos config validate [--config <path>] [--json]\n  gyblos tokenizer [--model <id>] [--json]\n\nRun:\n  gyblos seller start   (runs the seller daemon)\n  gyblos seller service install [--memory 3G] [--cpu 100%] [--dry-run] [--json]   (as the seller account, never root)\n  gyblos seller service uninstall [--dry-run] [--json]\n  gyblos seller service stop [--dry-run] [--json]   (it starts again at your next login or at boot)\n  gyblos seller service start [--dry-run] [--json]\n  gyblos seller service restart [--dry-run] [--json]   (keeps the installed service settings)\n  gyblos seller update   (installs the latest release in place, keeping this home, its keys and settings)\n\nCheck:\n  gyblos doctor [--online] [--json]   (reads GYBLOS_CONFIG or config.toml, like gyblos seller start; --online also calls remote engines)\n  gyblos seller status [--online] [--json]   (--online also looks the seller up in the discovery index)\n  gyblos logs [--role buyer|seller|lab] [--follow] [--json] [--level debug|info|warn|error] [--component <name>] [--operation <name>] [--correlation-id <id>] [--limit <1..1000>]\n  gyblos --version\n\nPublic listing:\n  gyblos seller register [--json]\n  gyblos seller verify github <user> [--gist <url|id>] [--json]   (links this seller to a GitHub account through a public or unlisted gist; its id becomes public)\n  gyblos seller verify github --status | --cancel [--json]\n  gyblos seller name "<name>" | --clear | --status [--json]   (an optional public name, not verified and not unique; put -- before a name that starts with -)\n\nPromo codes:\n  gyblos seller promo mint <count> <discountBps> <days> | list [--json]   (signed codes: 10000 bps is 100% free; a buyer redeems one at quote time)\n\nBuyer:\n  gyblos buyer <command>   (the buyer; gyblos buyer --help lists its commands)\n`;

const INIT_OPTIONS = {
  engine: { type: 'string' },
  url: { type: 'string' },
  model: { type: 'string' },
  'upstream-model': { type: 'string' },
  'context-tokens': { type: 'string' },
  thinking: { type: 'string' },
  'max-concurrent-requests': { type: 'string' },
  'api-key-env': { type: 'string' },
  'daily-cap': { type: 'string' },
  'per-buyer-cap': { type: 'string' },
  transport: { type: 'string' },
  'https-origin': { type: 'string' },
  'https-bind': { type: 'string' },
  network: { type: 'string' },
  publish: { type: 'boolean' },
  'no-publish': { type: 'boolean' },
  force: { type: 'boolean' },
} as const;
const INIT_FLAG_NAMES = Object.keys(
  INIT_OPTIONS,
) as (keyof typeof INIT_OPTIONS)[];
function parseCommand(args: readonly string[]) {
  try {
    return parseArgs({
      args: [...args],
      options: {
        config: { type: 'string' },
        online: { type: 'boolean' },
        memory: { type: 'string' },
        cpu: { type: 'string' },
        'dry-run': { type: 'boolean' },
        json: { type: 'boolean' },
        ...INIT_OPTIONS,
      },
      allowPositionals: true,
    });
  } catch {
    return undefined;
  }
}

type CommandValues = NonNullable<ReturnType<typeof parseCommand>>['values'];

// The service flags belong to `seller service` only.
const usesServiceFlags = (values: CommandValues) =>
  values.memory !== undefined ||
  values.cpu !== undefined ||
  values['dry-run'] !== undefined;

// The init flags belong to `seller init` only.
const usesInitFlags = (values: CommandValues) =>
  INIT_FLAG_NAMES.some((flag) => values[flag] !== undefined);

function runInit(values: CommandValues, context: CliContext) {
  return initCommand(
    {
      engine: values.engine,
      url: values.url,
      model: values.model,
      upstreamModel: values['upstream-model'],
      contextTokens: values['context-tokens'],
      thinking: values.thinking,
      maxConcurrentRequests: values['max-concurrent-requests'],
      apiKeyEnv: values['api-key-env'],
      dailyCap: values['daily-cap'],
      perBuyerCap: values['per-buyer-cap'],
      transport: values.transport,
      httpsOrigin: values['https-origin'],
      httpsBind: values['https-bind'],
      network: values.network,
      publish: values.publish ?? (values['no-publish'] ? false : undefined),
      force: values.force === true,
    },
    {
      env: context.env,
      cwd: context.cwd ?? process.cwd(),
      stdout: context.stdout,
      stderr: context.stderr,
      json: values.json === true,
      platform: context.service?.platform,
    },
    context.prompt,
  );
}

function runService(
  command: string | undefined,
  values: CommandValues,
  context: CliContext,
) {
  return serviceCommand(
    command,
    {
      memory: values.memory,
      cpu: values.cpu,
      dryRun: values['dry-run'] === true,
    },
    {
      env: context.env,
      cwd: context.cwd ?? process.cwd(),
      stdout: context.stdout,
      stderr: context.stderr,
      doctor: context.doctor,
      json: values.json === true,
    },
    context.service,
  );
}

function runStatus(
  options: { online: boolean; json: boolean },
  context: CliContext,
) {
  return statusCommand(
    options,
    {
      env: context.env,
      cwd: context.cwd ?? process.cwd(),
      stdout: context.stdout,
      stderr: context.stderr,
    },
    context.status,
  );
}

const isBareRegister = ({
  positionals,
  values,
}: NonNullable<ReturnType<typeof parseCommand>>) =>
  positionals.join(' ') ===
    `${ENTRY_COMMANDS.SELLER} ${SELLER_COMMANDS.REGISTER}` &&
  Object.entries(values).every(
    ([key, value]) => key === 'json' || value === undefined,
  );

function runRegister(context: CliContext, json: boolean) {
  return registerCommand(
    {
      env: context.env,
      cwd: context.cwd ?? process.cwd(),
      stdout: json ? () => undefined : context.stdout,
      stderr: json ? () => undefined : context.stderr,
      json,
      ...(json ? { document: context.stdout } : {}),
    },
    {
      fetch: context.fetch ?? ((input, init) => fetch(input, init)),
      prompt: context.prompt,
      registerIdentity: context.registerIdentity,
      waitForFunds: context.waitForFunds,
      interrupt: context.interrupt,
    },
  );
}

function printUsage(context: CliContext) {
  context.stderr(USAGE);
  return EXIT.failure;
}

function usageFailure(context: CliContext, json: boolean) {
  if (!json) return printUsage(context);
  return jsonFailure(
    context,
    CLI_FAILURE_CODES.USAGE,
    'the command line was not understood',
    EXIT.failure,
    { usage: USAGE },
  );
}

function sellerRoute(args: readonly string[], context: CliContext) {
  if (args[0] !== ENTRY_COMMANDS.SELLER) return undefined;
  if (args[1] === SELLER_COMMANDS.RPC)
    return rpcCommand(args.slice(2), {
      ...context,
      platform: context.service?.platform,
    });
  if (args[1] === SELLER_COMMANDS.VERIFY)
    return verifyCommand(args.slice(2), context);
  if (args[1] === SELLER_COMMANDS.NAME)
    return nameCommand(args.slice(2), context);
  if (args[1] === SELLER_PROMO) return promoCommand(args.slice(2), context);
  if (args[1] === SELLER_UPDATE)
    return updateCommand('seller', args.slice(2), {
      env: context.env,
      cwd: context.cwd ?? process.cwd(),
      stdout: context.stdout,
      stderr: context.stderr,
    });
  return undefined;
}

function configValidateRoute(
  parsed: NonNullable<ReturnType<typeof parseCommand>>,
  group: string | undefined,
  command: string | undefined,
  rest: readonly string[],
  context: CliContext,
  json: boolean,
) {
  if (
    group !== CLI_COMMANDS.CONFIG ||
    command !== CONFIG_COMMANDS.VALIDATE ||
    rest.length ||
    parsed.values.online !== undefined ||
    usesServiceFlags(parsed.values)
  )
    return undefined;
  // validate checks the file it is given (--config, else ./config.toml), not GYBLOS_CONFIG: doctor does that.
  return validate(
    resolve(
      context.cwd ?? process.cwd(),
      parsed.values.config ?? NODE_CONFIG_FILENAME,
    ),
    context,
    json,
  );
}

export async function runCli(
  args: readonly string[],
  context: CliContext,
): Promise<number> {
  if (args[0] === CLI_COMMANDS.LOGS) return logsCommand(args.slice(1), context);
  const json = jsonRequested(args);
  const active: CliContext = json
    ? { ...context, json, prompt: undefined }
    : { ...context, json };
  const routed = sellerRoute(args, active);
  if (routed) return routed;
  const parsed = parseCommand(args);
  const [group, command, ...rest] = parsed?.positionals ?? [];
  if (parsed && isBareRegister(parsed)) return runRegister(active, json);
  if (
    parsed &&
    group === ENTRY_COMMANDS.SELLER &&
    command === SELLER_COMMANDS.INIT &&
    rest.length === 0 &&
    parsed.values.config === undefined &&
    parsed.values.online === undefined &&
    !usesServiceFlags(parsed.values) &&
    !(parsed.values.publish && parsed.values['no-publish'])
  ) {
    return runInit(parsed.values, active);
  }
  if (
    parsed &&
    group === ENTRY_COMMANDS.SELLER &&
    command === SELLER_STATUS &&
    rest.length === 0 &&
    parsed.values.config === undefined &&
    !usesServiceFlags(parsed.values) &&
    !usesInitFlags(parsed.values)
  )
    return runStatus({ online: parsed.values.online === true, json }, context);
  if (parsed && usesInitFlags(parsed.values))
    return usageFailure(context, json);
  if (
    parsed &&
    group === ENTRY_COMMANDS.SELLER &&
    command === SELLER_COMMANDS.SERVICE &&
    rest.length === 1 &&
    parsed.values.config === undefined &&
    parsed.values.online === undefined
  ) {
    const code = await runService(rest[0], parsed.values, active);
    if (code !== undefined) return code;
  }
  // doctor reads exactly what node:start reads (GYBLOS_CONFIG or ./config.toml), so it takes no --config.
  if (
    parsed &&
    group === CLI_COMMANDS.DOCTOR &&
    command === undefined &&
    parsed.values.config === undefined &&
    !usesServiceFlags(parsed.values)
  ) {
    const ready = await doctor(
      {
        env: context.env,
        cwd: context.cwd ?? process.cwd(),
        probes: context.doctor,
        online: parsed.values.online === true,
        json,
      },
      active,
    );
    return ready ? EXIT.ok : EXIT.failure;
  }
  const validated = parsed
    ? configValidateRoute(parsed, group, command, rest, active, json)
    : undefined;
  return validated ?? usageFailure(context, json);
}

export async function main(args = process.argv.slice(2)) {
  // Questions only on a terminal; piped or scripted runs take flags and defaults.
  const terminal = process.stdin.isTTY ? terminalPrompt() : undefined;
  try {
    process.exitCode = await runCli(args, {
      env: process.env,
      stdout: (text) => process.stdout.write(text),
      writeAll: writeStdout,
      stderr: (text) => process.stderr.write(text),
      prompt: terminal?.prompt,
      interrupt: terminal?.signal,
    });
  } catch (error) {
    if (!jsonRequested(args)) throw error;
    process.exitCode = jsonFailure(
      { stdout: (text) => process.stdout.write(text) },
      CLI_FAILURE_CODES.UNEXPECTED,
      'the command failed unexpectedly',
      EXIT.failure,
    );
  } finally {
    terminal?.close();
  }
}
