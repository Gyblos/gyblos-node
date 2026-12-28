import { parseArgs } from 'node:util';

import { buyerKnowsToken } from '@gyblos/buyer/buyer-proof';
import { BUYER_KEYS_COMMANDS } from '@gyblos/buyer/command-constants';
import { PAID_BUYER } from '@gyblos/buyer/constants';
import { readPaidToken } from '@gyblos/buyer/paid-token';
import { LOCALHOST, PORTS } from '@gyblos/config';
import { atomicToUsdc, usdcToAtomic } from '@gyblos/node/node-config-price';
import { rolePath } from '@gyblos/node/roles';
import { BUYER_API, parseBuyerApiPolicy } from '@gyblos/protocol/buyer-api';
import {
  BUYER_API_KEYS,
  BUYER_KEY_ACTION,
  BuyerApiKeyError,
  parseBuyerApiKeysReply,
  type BuyerApiKeysSnapshot,
} from '@gyblos/protocol/buyer-api-keys';
import { P2P_ROLES } from '@gyblos/protocol/constants';

import { CLI_FAILURE_CODES, type CliFailureEntry } from './cli-constants';
import { jsonFailure, jsonRequested, jsonSuccess } from './cli-json';
import { createUx, type Ux } from './cli-ux';
import { EXIT } from './constants';

const USAGE =
  'Usage: gyblos buyer keys <create <name> [--limit <usdc>]|list|revoke <id>> [--json]';
const CREATE_USAGE =
  'Usage: gyblos buyer keys create <name> [--limit <usdc>] [--json]';
const REVOKE_USAGE = 'Usage: gyblos buyer keys revoke <id> [--json]';
const REQUEST_TIMEOUT_MS = 10_000;
const FIRST_SERVER_ERROR_STATUS = 500;
const UNCONFIRMED_CREATE =
  "Couldn't confirm that the key was created. Run `gyblos buyer keys list`: if it's there, revoke it and create another.";
const UNCONFIRMED_REVOKE =
  "Couldn't confirm that the key was revoked. Run `gyblos buyer keys list` to check.";
const NO_TOKEN =
  'No operator token found. Start the buyer first with `gyblos buyer start`.';
const BUYER_NOT_RUNNING =
  'Is the buyer running? Start it with `gyblos buyer start`.';

interface Output {
  stdout: (text: string) => void;
}

type Fail = (
  entry: CliFailureEntry,
  message: string,
  detail?: Record<string, unknown>,
) => void;

interface KeysContext {
  ux: Ux;
  output: Output;
  json: boolean;
  baseUrl: string;
  token: string;
  fail: Fail;
}

interface ParsedArgs {
  json: boolean;
  subcommand: string | undefined;
  positional: string[];
  limitAtomic: string;
}

class HttpStatusError extends Error {
  constructor(readonly status: number) {
    super(`HTTP ${status}`);
    this.name = 'HttpStatusError';
  }
}

function parseKeysArgs(argv: readonly string[]): ParsedArgs | undefined {
  try {
    const { values, positionals } = parseArgs({
      args: [...argv],
      options: {
        limit: { type: 'string' },
        json: { type: 'boolean', default: false },
      },
      allowPositionals: true,
    });
    let limitAtomic = '0';
    if (values.limit !== undefined) {
      try {
        limitAtomic = usdcToAtomic(values.limit).toString();
      } catch {
        return undefined;
      }
    }
    const [subcommand, ...rest] = positionals;
    return {
      json: values.json === true,
      subcommand,
      positional: rest,
      limitAtomic,
    };
  } catch {
    return undefined;
  }
}

async function readOperatorToken(): Promise<string | undefined> {
  try {
    return await readPaidToken(rolePath(P2P_ROLES.BUYER, PAID_BUYER.tokenFile));
  } catch {
    return undefined;
  }
}

async function requireBuyer({ baseUrl, token }: KeysContext) {
  const signal = AbortSignal.timeout(REQUEST_TIMEOUT_MS);
  if (!(await buyerKnowsToken(baseUrl, token, signal)))
    throw new Error('Not the buyer');
}

async function fetchStatusPolicyId(ctx: KeysContext) {
  const { baseUrl, token } = ctx;
  try {
    await requireBuyer(ctx);
    const url = new URL(BUYER_API.STATUS_PATH, baseUrl);
    const response = await fetch(url, {
      headers: { authorization: `Bearer ${token}` },
      redirect: 'error',
      signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
    });
    if (!response.ok) return undefined;
    const text = await response.text();
    if (Buffer.byteLength(text, 'utf8') > BUYER_API_KEYS.MAX_RESPONSE_BYTES)
      return undefined;
    const parsed: unknown = JSON.parse(text);
    const policy = parseBuyerApiPolicy(parsed);
    return policy.policyId;
  } catch {
    return undefined;
  }
}

type KeysReply =
  | { snapshot: BuyerApiKeysSnapshot; created: undefined }
  | { snapshot: BuyerApiKeysSnapshot; created: { id: string; secret: string } };

async function apiKeysRequest(
  baseUrl: string,
  token: string,
  method: 'GET' | 'POST',
  body?: Record<string, unknown>,
  policyId?: string,
): Promise<KeysReply> {
  const url = new URL(BUYER_API_KEYS.PATH, baseUrl);
  const headers: Record<string, string> = {
    authorization: `Bearer ${token}`,
  };
  if (method === 'POST') {
    headers['content-type'] = 'application/json';
    if (policyId) headers['if-match'] = `"${policyId}"`;
  }
  const response = await fetch(url, {
    method,
    headers,
    redirect: 'error',
    ...(body ? { body: JSON.stringify(body) } : {}),
    signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
  });
  if (!response.ok) throw new HttpStatusError(response.status);
  const text = await response.text();
  if (Buffer.byteLength(text, 'utf8') > BUYER_API_KEYS.MAX_RESPONSE_BYTES) {
    throw new Error('Response too large');
  }
  const parsed: unknown = JSON.parse(text);
  return parseBuyerApiKeysReply(parsed) as KeysReply;
}

function limitText(limitAtomic: string): string {
  return limitAtomic === '0'
    ? 'free models only'
    : `${atomicToUsdc(BigInt(limitAtomic))} USDC`;
}

function reportKeysError(
  ctx: KeysContext,
  action: string,
  error: unknown,
  unconfirmed?: string,
): void {
  if (
    unconfirmed !== undefined &&
    (!(error instanceof HttpStatusError) ||
      error.status >= FIRST_SERVER_ERROR_STATUS)
  ) {
    ctx.fail(CLI_FAILURE_CODES.REMOTE_FAILED, unconfirmed);
    return;
  }
  if (error instanceof HttpStatusError) {
    ctx.fail(
      CLI_FAILURE_CODES.REMOTE_FAILED,
      `Could not ${action}: HTTP ${error.status}`,
    );
    return;
  }
  if (error instanceof BuyerApiKeyError) {
    ctx.fail(
      CLI_FAILURE_CODES.REMOTE_FAILED,
      `Could not ${action}: ${error.code}`,
      { code: error.code },
    );
    return;
  }
  ctx.fail(
    CLI_FAILURE_CODES.REMOTE_FAILED,
    `Could not ${action}. ${BUYER_NOT_RUNNING}`,
  );
}

function showKeyList(ux: Ux, reply: KeysReply): void {
  const keys = reply.snapshot.keys;
  if (keys.length === 0) {
    process.stdout.write(ux.dim('No API keys yet.\n'));
    return;
  }
  process.stdout.write(`${ux.info('API Keys')}\n`);
  for (const entry of keys) {
    const status = entry.revoked ? ux.error('revoked') : ux.success('active');
    process.stdout.write(
      `  ${ux.bold(entry.name)} ${ux.dim(`(${entry.id})`)} ${status}\n`,
    );
    process.stdout.write(
      `    ${ux.dim('Limit:')} ${limitText(entry.limitAtomic)} ${ux.dim('Spent:')} ${atomicToUsdc(BigInt(entry.spentAtomic))} USDC\n`,
    );
  }
}

async function handleList(ctx: KeysContext): Promise<void> {
  try {
    await requireBuyer(ctx);
    const reply = await apiKeysRequest(ctx.baseUrl, ctx.token, 'GET');
    if (ctx.json) {
      process.exitCode = jsonSuccess(ctx.output, reply);
      return;
    }
    showKeyList(ctx.ux, reply);
  } catch (error) {
    reportKeysError(ctx, 'list keys', error);
  }
}

async function handleCreate(
  ctx: KeysContext,
  positional: string[],
  limitAtomic: string,
): Promise<void> {
  const name = positional[0];
  if (name === undefined || name.startsWith('--')) {
    ctx.fail(CLI_FAILURE_CODES.USAGE, CREATE_USAGE);
    return;
  }
  const policyId = await fetchStatusPolicyId(ctx);
  if (!policyId) {
    ctx.fail(
      CLI_FAILURE_CODES.REMOTE_FAILED,
      `Could not create key (could not read buyer policy). ${BUYER_NOT_RUNNING}`,
    );
    return;
  }
  let reply: KeysReply;
  try {
    reply = await apiKeysRequest(
      ctx.baseUrl,
      ctx.token,
      'POST',
      { action: BUYER_KEY_ACTION.CREATE, name, limitAtomic },
      policyId,
    );
  } catch (error) {
    reportKeysError(ctx, 'create key', error, UNCONFIRMED_CREATE);
    return;
  }
  if (!reply.created) {
    ctx.fail(CLI_FAILURE_CODES.REMOTE_FAILED, UNCONFIRMED_CREATE);
    return;
  }
  if (ctx.json) {
    process.exitCode = jsonSuccess(ctx.output, {
      id: reply.created.id,
      secret: reply.created.secret,
      name,
      limitAtomic,
    });
    return;
  }
  process.stdout.write(
    `\n${ctx.ux.box([
      '  API key created!',
      '',
      `  Name:   ${name}`,
      `  ID:     ${reply.created.id}`,
      `  Key:    ${reply.created.secret}`,
      `  Limit:  ${limitText(limitAtomic)}`,
      '',
      '  Save this key now — it is shown only once.',
    ])}\n`,
  );
}

async function handleRevoke(
  ctx: KeysContext,
  positional: string[],
): Promise<void> {
  const id = positional[0];
  if (id === undefined || id.startsWith('--')) {
    ctx.fail(CLI_FAILURE_CODES.USAGE, REVOKE_USAGE);
    return;
  }
  const policyId = await fetchStatusPolicyId(ctx);
  if (!policyId) {
    ctx.fail(
      CLI_FAILURE_CODES.REMOTE_FAILED,
      `Could not revoke key (could not read buyer policy). ${BUYER_NOT_RUNNING}`,
    );
    return;
  }
  try {
    await apiKeysRequest(
      ctx.baseUrl,
      ctx.token,
      'POST',
      { action: BUYER_KEY_ACTION.REVOKE, id },
      policyId,
    );
  } catch (error) {
    reportKeysError(ctx, 'revoke key', error, UNCONFIRMED_REVOKE);
    return;
  }
  if (ctx.json) {
    process.exitCode = jsonSuccess(ctx.output, { revoked: id });
    return;
  }
  process.stdout.write(ctx.ux.success(`Key ${id} revoked.\n`));
}

export async function keysCommand(argv: readonly string[]): Promise<void> {
  const output: Output = { stdout: (text) => process.stdout.write(text) };
  const parsed = parseKeysArgs(argv);
  const json = parsed ? parsed.json : jsonRequested(argv);
  const ux = createUx({ json, isTTY: process.stdout.isTTY });
  const fail: Fail = (entry, message, detail) => {
    if (json) {
      process.exitCode = jsonFailure(
        output,
        entry,
        message,
        EXIT.failure,
        detail,
      );
      return;
    }
    console.error(ux.error(message));
    process.exitCode = EXIT.failure;
  };
  if (!parsed) {
    fail(CLI_FAILURE_CODES.USAGE, USAGE);
    return;
  }
  const { subcommand, positional, limitAtomic } = parsed;
  const usage =
    subcommand === BUYER_KEYS_COMMANDS.CREATE
      ? CREATE_USAGE
      : subcommand === BUYER_KEYS_COMMANDS.REVOKE
        ? REVOKE_USAGE
        : USAGE;
  const known =
    subcommand === BUYER_KEYS_COMMANDS.LIST ||
    subcommand === BUYER_KEYS_COMMANDS.CREATE ||
    subcommand === BUYER_KEYS_COMMANDS.REVOKE;
  const expected = subcommand === BUYER_KEYS_COMMANDS.LIST ? 0 : 1;
  if (!subcommand || !known || positional.length !== expected) {
    fail(CLI_FAILURE_CODES.USAGE, usage);
    return;
  }
  const token = await readOperatorToken();
  if (!token) {
    fail(CLI_FAILURE_CODES.REMOTE_FAILED, NO_TOKEN);
    return;
  }
  const ctx: KeysContext = {
    ux,
    output,
    json,
    baseUrl: `http://${LOCALHOST}:${PORTS.buyerProxy}`,
    token,
    fail,
  };
  if (subcommand === BUYER_KEYS_COMMANDS.LIST) return handleList(ctx);
  if (subcommand === BUYER_KEYS_COMMANDS.CREATE)
    return handleCreate(ctx, positional, limitAtomic);
  return handleRevoke(ctx, positional);
}
