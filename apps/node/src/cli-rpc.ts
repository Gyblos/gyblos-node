import { LOOPBACK_HOST_NAMES, NODE_ENVIRONMENT } from '@gyblos/config';
import { chainForMint, type SolanaChain } from '@gyblos/config/chain';
import { readGenesis, type GenesisReader } from '@gyblos/node/chain-payments';
import { configurationRpcUrl } from '@gyblos/node/configuration';
import { NODE_ERROR_CODES } from '@gyblos/node/constants';
import { setRoleRpcUrl } from '@gyblos/node/role-rpc';
import { loadRole } from '@gyblos/node/roles';
import { P2P_ROLES } from '@gyblos/protocol/constants';

import { CLI_FAILURE_CODES } from './cli-constants';
import { failureEntry, RPC_ERRORS } from './cli-failure';
import { urlOrigin } from './cli-format';
import type { Prompt } from './cli-init';
import { jsonSuccess } from './cli-json';
import { failureDocument, successDocument, writeResult } from './cli-result';
import {
  CLI_JSON_FLAG,
  EXIT,
  RPC_COMMANDS,
  SELLER_ROLE_ERRORS,
} from './constants';

export interface RpcCommandContext {
  env: Readonly<Record<string, string | undefined>>;
  stdout: (text: string) => void;
  stderr: (text: string) => void;
  prompt?: Prompt;
  // The chain an RPC serves; tests inject one so they never reach the network.
  genesis?: GenesisReader;
  json?: boolean;
  platform?: NodeJS.Platform;
}

const USAGE =
  'Usage: gyblos seller rpc          (shows the RPC this seller uses)\n       gyblos seller rpc set      (asked for on a terminal; scripts set GYBLOS_RPC_URL)\n       gyblos seller rpc reset    (back to the public RPC of the seller network)\n';
const RESTART =
  'Restart the seller to use it: Docker, `docker compose restart seller` where you installed it; background service, `gyblos seller service restart`, which keeps its settings; otherwise stop `gyblos seller start` and run it again.\n';
const FOREGROUND_RESTART =
  'Restart the seller to use it: Docker, `docker compose restart seller` where you installed it; otherwise stop `gyblos seller start` and run it again.\n';
const restartAdvice = (platform: NodeJS.Platform | undefined) =>
  (platform ?? process.platform) === 'win32' ? FOREGROUND_RESTART : RESTART;
const NO_SELLER =
  'gyblos seller rpc: no seller is set up in this home; run setup first.\n';
const UNWRITABLE =
  "gyblos seller rpc: this seller's role file cannot be written; nothing was changed.\n";
const STALE_MESSAGE = `gyblos seller rpc set: ${NODE_ENVIRONMENT.rpcUrl} already uses this seller's RPC; run it on a terminal (for Docker, \`docker compose exec\` without -T) to be asked for the new one.
`;
// urlOf's answer when GYBLOS_RPC_URL is the saved RPC and no terminal can be asked.
const STALE = Symbol('stale');
const UNREADABLE =
  "gyblos seller rpc: this seller's role file cannot be read; nothing was changed.\n";
const HELP = new Set(['--help', '-h']);
const LOCAL_HOSTS: ReadonlySet<string> = new Set(LOOPBACK_HOST_NAMES);

const environment = (values: RpcCommandContext['env']) =>
  values as Record<string, string | undefined>;

const sameUrl = (left: string, right: string) => {
  try {
    return new URL(left).href === new URL(right).href;
  } catch {
    return left === right;
  }
};

// The new URL: asked on a terminal, always, since GYBLOS_RPC_URL may be the first install's value Docker's
// seller.env keeps in the container. Without a terminal (a script), GYBLOS_RPC_URL, unless it is the RPC
// already saved.
async function urlOf(
  context: RpcCommandContext,
  current: string,
  chain: SolanaChain,
) {
  if (context.prompt)
    return (await context.prompt(`Solana ${chain.network} RPC URL: `)).trim();
  const given = context.env[NODE_ENVIRONMENT.rpcUrl]?.trim();
  if (given === undefined) return undefined;
  if (sameUrl(given, current)) return STALE;
  context.stdout(`Using ${NODE_ENVIRONMENT.rpcUrl}.\n`);
  return given;
}

async function save(
  context: RpcCommandContext,
  raw: string,
  chain: SolanaChain,
  check = true,
): Promise<{
  exit: number;
  data?: Record<string, unknown>;
  failure?: {
    entry: ReturnType<typeof failureEntry>;
    message: string;
    code: string;
  };
}> {
  let url: string;
  try {
    url = configurationRpcUrl(raw, NODE_ERROR_CODES.INVALID_ROLE_CONFIGURATION);
  } catch {
    url = '';
  }
  // The URL carries the provider's key and every answer the fee payer relies on: plain http only locally.
  const parsed = url ? new URL(url) : undefined;
  if (
    !parsed ||
    (parsed.protocol === 'http:' && !LOCAL_HOSTS.has(parsed.hostname))
  ) {
    const message =
      'gyblos seller rpc: not an https URL (http only on this computer); nothing was changed.';
    context.stderr(`${message}\n`);
    return {
      exit: EXIT.failure,
      failure: {
        entry: failureEntry(RPC_ERRORS.INVALID_URL),
        message,
        code: RPC_ERRORS.INVALID_URL,
      },
    };
  }
  const genesis = context.genesis ?? readGenesis;
  const served = check
    ? await genesis(url).catch(() => undefined)
    : chain.genesis;
  if (served !== chain.genesis) {
    const message = `gyblos seller rpc: ${urlOrigin(url)} did not answer as Solana ${chain.network}; nothing was changed.`;
    context.stderr(`${message}\n`);
    return {
      exit: EXIT.failure,
      failure: {
        entry: failureEntry(RPC_ERRORS.NETWORK_MISMATCH),
        message,
        code: RPC_ERRORS.NETWORK_MISMATCH,
      },
    };
  }
  try {
    await setRoleRpcUrl(P2P_ROLES.SELLER, url, environment(context.env));
  } catch {
    context.stderr(UNWRITABLE);
    return {
      exit: EXIT.failure,
      failure: {
        entry: failureEntry(RPC_ERRORS.UNWRITABLE),
        message: UNWRITABLE.trim(),
        code: RPC_ERRORS.UNWRITABLE,
      },
    };
  }
  context.stdout(
    `Saved: this seller now uses ${urlOrigin(url)}.\n${restartAdvice(context.platform)}`,
  );
  return {
    exit: EXIT.ok,
    data: {
      network: chain.network,
      rpc: urlOrigin(url),
      saved: true,
      restart: true,
    },
  };
}

type RoleResult =
  | { readonly role: NonNullable<Awaited<ReturnType<typeof loadRole>>> }
  | { readonly message: string; readonly code: string };

// The seller role, or the message saying why there is none: missing, or present but unreadable.
async function sellerRole(context: RpcCommandContext): Promise<RoleResult> {
  try {
    const role = await loadRole(P2P_ROLES.SELLER, environment(context.env));
    return role.role === P2P_ROLES.SELLER
      ? { role }
      : { message: NO_SELLER, code: SELLER_ROLE_ERRORS.NOT_SELLER };
  } catch (error) {
    return (error as NodeJS.ErrnoException).code === 'ENOENT'
      ? { message: NO_SELLER, code: SELLER_ROLE_ERRORS.MISSING }
      : { message: UNREADABLE, code: SELLER_ROLE_ERRORS.UNREADABLE };
  }
}

export async function rpcCommand(
  args: readonly string[],
  context: RpcCommandContext,
) {
  const json = args.includes(CLI_JSON_FLAG);
  const words = args.filter((word) => word !== CLI_JSON_FLAG);
  const sink: RpcCommandContext = json
    ? { ...context, stdout: () => undefined, stderr: () => undefined }
    : context;
  const fail = (
    entry: ReturnType<typeof failureEntry>,
    message: string,
    exit: number = EXIT.failure,
    detail?: Record<string, unknown>,
  ) => {
    if (json)
      return writeResult(
        context,
        failureDocument(entry, message, detail),
        exit,
      );
    sink.stderr(`${message}\n`);
    return exit;
  };
  const [action, ...rest] = words;
  if (words.length === 1 && HELP.has(action!)) {
    if (json) return jsonSuccess(context, { usage: USAGE });
    sink.stdout(USAGE);
    return EXIT.ok;
  }
  if (
    rest.length ||
    (action !== undefined &&
      !Object.values<string>(RPC_COMMANDS).includes(action))
  )
    return fail(CLI_FAILURE_CODES.USAGE, USAGE.trim());
  const found = await sellerRole(sink);
  if ('message' in found)
    return fail(failureEntry(found.code), found.message.trim(), EXIT.failure, {
      code: found.code,
    });
  const role = found.role;
  const chain = chainForMint(role.mint);
  if (action === undefined) {
    const kind =
      role.rpcUrl === chain.rpcUrl ? ` (the public ${chain.network} RPC)` : '';
    if (json)
      return writeResult(
        context,
        successDocument({
          network: chain.network,
          rpc: urlOrigin(role.rpcUrl),
          public: role.rpcUrl === chain.rpcUrl,
        }),
      );
    sink.stdout(`This seller uses ${urlOrigin(role.rpcUrl)}${kind}.\n`);
    return EXIT.ok;
  }
  // The public RPC is the default every seller starts with: no need to reach it to go back to it.
  const saved =
    action === RPC_COMMANDS.RESET
      ? await save(sink, chain.rpcUrl, chain, false)
      : await savedFromInput(sink, role, chain, fail);
  if (json && saved.failure)
    return writeResult(
      context,
      failureDocument(saved.failure.entry, saved.failure.message, {
        code: saved.failure.code,
      }),
      saved.exit,
    );
  if (json && saved.data !== undefined)
    writeResult(context, successDocument(saved.data));
  return saved.exit;
}

async function savedFromInput(
  context: RpcCommandContext,
  role: { rpcUrl: string },
  chain: SolanaChain,
  fail: (
    entry: ReturnType<typeof failureEntry>,
    message: string,
    exit?: number,
    detail?: Record<string, unknown>,
  ) => number,
) {
  const url = await urlOf(context, role.rpcUrl, chain);
  if (url === STALE)
    return { exit: fail(CLI_FAILURE_CODES.USAGE, STALE_MESSAGE.trim()) };
  if (url === undefined)
    return {
      exit: fail(
        CLI_FAILURE_CODES.USAGE,
        `gyblos seller rpc set: set ${NODE_ENVIRONMENT.rpcUrl}, or run it on a terminal to be asked.`,
      ),
    };
  return save(context, url, chain);
}
