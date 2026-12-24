import { PAID_BUYER } from '@gyblos/buyer/constants';
import { readPaidToken } from '@gyblos/buyer/paid-token';
import { PORTS } from '@gyblos/config';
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

import { jsonArguments } from './cli-json';
import { createUx, type Ux } from './cli-ux';
import { EXIT } from './constants';

const USAGE =
  'Usage: gyblos buyer keys <create <name> [--limit <usdc>]|list|revoke <id>> [--port <port>] [--json]';
const REQUEST_TIMEOUT_MS = 10_000;
const USDC_ATOMIC_PER_USDC = 1_000_000;
const USDC_FRACTION_DIGITS = 6;
const KEY_ID_PREFIX_LENGTH = 8;
const MAX_PORT = 65535;
const KNOWN_FLAGS = new Set(['--port', '--limit', '--json']);

interface KeysOptions {
  json: boolean;
  port: number;
}

interface ParsedArgs {
  options: KeysOptions;
  subcommand: string | undefined;
  positional: string[];
  limitUsdc: string;
}

function parseKeysArgs(argv: readonly string[]): ParsedArgs | undefined {
  const { json, args } = jsonArguments(argv);
  let port: number = PORTS.buyerProxy;
  let limitUsdc = '0';
  const positional: string[] = [];
  for (let i = 0; i < args.length; i++) {
    const arg: string | undefined = args[i];
    if (arg === undefined) continue;
    if (arg === '--port') {
      const next: string | undefined = args[i + 1];
      if (next === undefined) return undefined;
      const parsed = Number(next);
      if (!Number.isInteger(parsed) || parsed <= 0 || parsed > MAX_PORT)
        return undefined;
      port = parsed;
      i++;
    } else if (arg === '--limit') {
      const next: string | undefined = args[i + 1];
      if (next === undefined) return undefined;
      if (!/^\d+(\.\d{1,6})?$/.test(next)) return undefined;
      limitUsdc = next;
      i++;
    } else if (arg.startsWith('--')) {
      if (!KNOWN_FLAGS.has(arg)) return undefined;
    } else {
      positional.push(arg);
    }
  }
  return {
    options: { json, port },
    subcommand: positional[0],
    positional: positional.slice(1),
    limitUsdc,
  };
}

async function readOperatorToken(): Promise<string | undefined> {
  try {
    const tokenPath = rolePath(P2P_ROLES.BUYER, PAID_BUYER.tokenFile);
    return await readPaidToken(tokenPath);
  } catch {
    return undefined;
  }
}

function usdcToAtomic(usdc: string): string {
  const match = /^(\d+)(?:\.(\d{1,6}))?$/.exec(usdc);
  if (!match) throw new Error('Invalid USDC amount');
  const whole: string = match[1] ?? '0';
  const fraction: string = (match[2] ?? '').padEnd(USDC_FRACTION_DIGITS, '0');
  const atomic =
    BigInt(whole) * BigInt(USDC_ATOMIC_PER_USDC) + BigInt(fraction);
  if (atomic.toString().length > BUYER_API.MAX_ATOMIC_DIGITS)
    throw new Error('USDC amount too large');
  return atomic.toString();
}

async function fetchStatusPolicyId(
  baseUrl: string,
  token: string,
): Promise<string | undefined> {
  try {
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
  if (!response.ok) {
    throw new Error(`HTTP ${response.status}`);
  }
  const text = await response.text();
  if (Buffer.byteLength(text, 'utf8') > BUYER_API_KEYS.MAX_RESPONSE_BYTES) {
    throw new Error('Response too large');
  }
  const parsed: unknown = JSON.parse(text);
  return parseBuyerApiKeysReply(parsed) as KeysReply;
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
      `  ${ux.bold(entry.name)} ${ux.dim(`(${entry.id.slice(0, KEY_ID_PREFIX_LENGTH)}...)`)} ${status}\n`,
    );
    process.stdout.write(
      `    ${ux.dim('Limit:')} ${entry.limitAtomic} ${ux.dim('Spent:')} ${entry.spentAtomic}\n`,
    );
  }
}

function reportKeysError(ux: Ux, action: string, error: unknown): void {
  if (error instanceof BuyerApiKeyError) {
    console.error(ux.error(`Could not ${action}: ${error.code}`));
  } else if (error instanceof Error && error.message.startsWith('HTTP ')) {
    console.error(ux.error(`Could not ${action}: ${error.message}`));
  } else if (
    error instanceof Error &&
    (error.message.includes('USDC') || error.message.includes('amount'))
  ) {
    console.error(ux.error(`Could not ${action}: ${error.message}`));
  } else {
    console.error(
      ux.error(
        `Could not ${action}. Is the buyer running? Start it with \`gyblos buyer start\`.`,
      ),
    );
  }
  process.exitCode = EXIT.failure;
}

async function handleList(
  ux: Ux,
  baseUrl: string,
  token: string,
  json: boolean,
): Promise<void> {
  try {
    const reply = await apiKeysRequest(baseUrl, token, 'GET');
    if (json) {
      process.stdout.write(`${JSON.stringify(reply)}\n`);
    } else {
      showKeyList(ux, reply);
    }
  } catch (error) {
    reportKeysError(ux, 'list keys', error);
  }
}

async function handleCreate(
  ux: Ux,
  baseUrl: string,
  token: string,
  positional: string[],
  limitUsdc: string,
  json: boolean,
): Promise<void> {
  const name = positional[0];
  if (!name || name.startsWith('--')) {
    console.error('Usage: gyblos buyer keys create <name> [--limit <usdc>]');
    process.exitCode = EXIT.failure;
    return;
  }

  try {
    const limitAtomic = usdcToAtomic(limitUsdc);
    const policyId = await fetchStatusPolicyId(baseUrl, token);
    if (!policyId) {
      reportKeysError(
        ux,
        'create key (could not read buyer policy)',
        undefined,
      );
      return;
    }
    const reply = await apiKeysRequest(
      baseUrl,
      token,
      'POST',
      {
        action: BUYER_KEY_ACTION.CREATE,
        name,
        limitAtomic,
      },
      policyId,
    );

    if (!reply.created) {
      console.error(ux.error('Key creation failed.'));
      process.exitCode = EXIT.failure;
      return;
    }

    if (json) {
      process.stdout.write(
        `${JSON.stringify({
          id: reply.created.id,
          secret: reply.created.secret,
          name,
          limitAtomic,
        })}\n`,
      );
    } else {
      process.stdout.write(
        `\n${ux.box([
          '  API key created!',
          '',
          `  Name:   ${name}`,
          `  Key:    ${reply.created.secret}`,
          `  Limit:  ${limitUsdc} USDC`,
          '',
          '  Save this key now — it is shown only once.',
        ])}\n`,
      );
    }
  } catch (error) {
    reportKeysError(ux, 'create key', error);
  }
}

async function handleRevoke(
  ux: Ux,
  baseUrl: string,
  token: string,
  positional: string[],
  json: boolean,
): Promise<void> {
  const id = positional[0];
  if (!id || id.startsWith('--')) {
    console.error('Usage: gyblos buyer keys revoke <id>');
    process.exitCode = EXIT.failure;
    return;
  }

  try {
    const policyId = await fetchStatusPolicyId(baseUrl, token);
    if (!policyId) {
      reportKeysError(
        ux,
        'revoke key (could not read buyer policy)',
        undefined,
      );
      return;
    }
    await apiKeysRequest(
      baseUrl,
      token,
      'POST',
      { action: BUYER_KEY_ACTION.REVOKE, id },
      policyId,
    );

    if (json) {
      process.stdout.write(`${JSON.stringify({ revoked: id })}\n`);
    } else {
      process.stdout.write(ux.success(`Key ${id} revoked.\n`));
    }
  } catch (error) {
    reportKeysError(ux, 'revoke key', error);
  }
}

export async function keysCommand(argv: readonly string[]): Promise<void> {
  const parsed = parseKeysArgs(argv);
  if (!parsed) {
    console.error(USAGE);
    process.exitCode = EXIT.failure;
    return;
  }

  const { options, subcommand, positional, limitUsdc } = parsed;
  const ux = createUx({ json: options.json, isTTY: process.stdout.isTTY });
  const baseUrl = `http://127.0.0.1:${options.port}`;

  if (!subcommand) {
    console.error(USAGE);
    process.exitCode = EXIT.failure;
    return;
  }

  if (
    subcommand !== 'list' &&
    subcommand !== 'create' &&
    subcommand !== 'revoke'
  ) {
    console.error(USAGE);
    process.exitCode = EXIT.failure;
    return;
  }

  const token = await readOperatorToken();
  if (!token) {
    console.error(
      ux.error(
        'No operator token found. Start the buyer first with `gyblos buyer start`.',
      ),
    );
    process.exitCode = EXIT.failure;
    return;
  }

  if (subcommand === 'list') {
    await handleList(ux, baseUrl, token, options.json);
    return;
  }
  if (subcommand === 'create') {
    await handleCreate(ux, baseUrl, token, positional, limitUsdc, options.json);
    return;
  }
  await handleRevoke(ux, baseUrl, token, positional, options.json);
}
