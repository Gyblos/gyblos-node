import { parseArgs } from 'node:util';

import {
  BUYER_COMMANDS,
  BUYER_KEY_OPERATION_CODES,
  type BuyerKeyOperationCode,
} from '@gyblos/buyer/constants';
import {
  BuyerKeyOperationError,
  createBuyerKey,
  listBuyerKeys,
  revokeBuyerKey,
} from '@gyblos/buyer/key-management';
import type { HomeEnvironment } from '@gyblos/config';
import { atomicToUsdc, usdcToAtomic } from '@gyblos/node/node-config-price';
import { BUYER_API } from '@gyblos/protocol/buyer-api';
import {
  BUYER_API_KEYS,
  BUYER_KEY_CODES,
  BuyerApiKeyError,
  type BuyerKeyCode,
} from '@gyblos/protocol/buyer-api-keys';

import { EXIT } from './constants';

const USAGE = `Usage: gyblos buyer ${BUYER_COMMANDS.KEYS} create <name> <limit USDC> [--json]
       gyblos buyer ${BUYER_COMMANDS.KEYS} list [--json]
       gyblos buyer ${BUYER_COMMANDS.KEYS} revoke <id> [--json]
`;

interface Output {
  write(text: string): unknown;
}
export interface BuyerKeysIo {
  environment: HomeEnvironment;
  fetch?: typeof fetch;
  out: Output;
  err: Output;
}

const ACTIONS = { CREATE: 'create', LIST: 'list', REVOKE: 'revoke' } as const;

function machine(out: Output, value: unknown) {
  out.write(JSON.stringify(value) + '\n');
}

function failure(
  io: BuyerKeysIo,
  json: boolean,
  code: BuyerKeyCode | BuyerKeyOperationCode,
  usage = false,
) {
  if (json) machine(io.out, { ok: false, code });
  else if (usage) io.err.write(USAGE);
  else io.err.write(`Buyer keys failed: ${code}\n`);
  return EXIT.failure;
}

function failureCode(error: unknown) {
  if (error instanceof BuyerApiKeyError) return error.code;
  if (error instanceof BuyerKeyOperationError) return error.code;
  return BUYER_KEY_OPERATION_CODES.UNAVAILABLE;
}

function validId(id: string | undefined): id is string {
  return id !== undefined && BUYER_API.POLICY_PATTERN.test(id);
}

function validName(name: string | undefined): name is string {
  return (
    name !== undefined &&
    name.trim().length > 0 &&
    name.length <= BUYER_API_KEYS.MAX_NAME
  );
}

function humanList(
  out: Output,
  snapshot: Awaited<ReturnType<typeof listBuyerKeys>>,
) {
  if (!snapshot.keys.length) {
    out.write('No buyer API keys.\n');
    return;
  }
  for (const key of snapshot.keys)
    out.write(
      `${key.id}  ${key.name}  limit ${atomicToUsdc(BigInt(key.limitAtomic))} USDC, spent ${atomicToUsdc(BigInt(key.spentAtomic))} USDC, reserved ${atomicToUsdc(BigInt(key.reservedAtomic))} USDC${key.revoked ? '  revoked' : ''}\n`,
    );
}

export async function run(
  args: readonly string[],
  io: BuyerKeysIo,
): Promise<number> {
  let parsed: ReturnType<typeof parseArgs>;
  try {
    parsed = parseArgs({
      args: [...args],
      allowPositionals: true,
      strict: true,
      options: {
        json: { type: 'boolean' },
        help: { type: 'boolean', short: 'h' },
      },
    });
  } catch {
    return failure(io, args.includes('--json'), BUYER_KEY_CODES.INVALID, true);
  }
  const json = parsed.values.json === true;
  const [action, ...positionals] = parsed.positionals;
  if (parsed.values.help) {
    io.out.write(USAGE);
    return EXIT.ok;
  }
  const options = {
    environment: io.environment,
    ...(io.fetch ? { fetch: io.fetch } : {}),
  };
  try {
    if (action === ACTIONS.LIST && positionals.length === 0) {
      const snapshot = await listBuyerKeys(options);
      if (json) machine(io.out, { ok: true, snapshot });
      else humanList(io.out, snapshot);
      return EXIT.ok;
    }
    if (action === ACTIONS.CREATE && positionals.length === 2) {
      const [name, limit] = positionals;
      if (!validName(name) || limit === undefined)
        return failure(io, json, BUYER_KEY_CODES.INVALID, true);
      let limitAtomic: string;
      try {
        limitAtomic = usdcToAtomic(limit).toString();
      } catch {
        return failure(io, json, BUYER_KEY_CODES.INVALID, true);
      }
      const reply = await createBuyerKey(options, name, limitAtomic);
      if (json) machine(io.out, { ok: true, ...reply });
      else {
        io.out.write('API key created.\n');
        if (reply.created) {
          io.out.write(`ID: ${reply.created.id}\n`);
          io.out.write(`Secret: ${reply.created.secret}\n`);
        }
        io.out.write('Store the secret now; it cannot be shown again.\n');
      }
      return EXIT.ok;
    }
    if (
      action === ACTIONS.REVOKE &&
      positionals.length === 1 &&
      validId(positionals[0])
    ) {
      const id = positionals[0];
      const reply = await revokeBuyerKey(options, id);
      if (json) machine(io.out, { ok: true, ...reply });
      else io.out.write(`API key revoked: ${id}\n`);
      return EXIT.ok;
    }
    return failure(io, json, BUYER_KEY_CODES.INVALID, true);
  } catch (error) {
    return failure(io, json, failureCode(error));
  }
}

export async function main(args: readonly string[]) {
  const code = await run(args, {
    environment: process.env,
    out: process.stdout,
    err: process.stderr,
  });
  if (code !== EXIT.ok) process.exitCode = code;
}
