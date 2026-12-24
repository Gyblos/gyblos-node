import { paidToken } from '@gyblos/buyer/paid-token';
import { PAID_BUYER } from '@gyblos/buyer/constants';
import { PORTS } from '@gyblos/config';
import { rolePath } from '@gyblos/node/roles';
import { P2P_ROLES } from '@gyblos/protocol/constants';

import { copyToClipboard } from './cli-clipboard';
import { jsonArguments } from './cli-json';
import { createUx, type Ux } from './cli-ux';
import { EXIT } from './constants';

const USAGE =
  'Usage: gyblos buyer keys <create <name> [--limit <usdc>]|list|revoke <id>> [--port <port>] [--json]';
const API_KEYS_PATH = '/v1/gyblos/api-keys';
const STATUS_PATH = '/v1/gyblos/status';
const REQUEST_TIMEOUT_MS = 10_000;
const USDC_ATOMIC_PER_USDC = 1_000_000;
const KEY_ID_PREFIX_LENGTH = 8;

interface KeysOptions {
  json: boolean;
  port: number;
}

interface BuyerStatus {
  policy?: { policyId: string };
}

interface ApiKeyEntry {
  id: string;
  name: string;
  limitAtomic: string;
  spentAtomic: string;
  revoked: boolean;
  hint?: string;
}

function parseKeysArgs(argv: readonly string[]): {
  options: KeysOptions;
  subcommand: string | undefined;
  positional: string[];
} {
  const { json, args } = jsonArguments(argv);
  let port: number = PORTS.buyerProxy;
  const positional: string[] = [];
  for (let i = 0; i < args.length; i++) {
    const arg: string | undefined = args[i];
    if (arg === undefined) continue;
    if (arg === '--port' && i + 1 < args.length) {
      const next: string | undefined = args[i + 1];
      if (next !== undefined) {
        port = Number(next);
        i++;
      }
    } else {
      positional.push(arg);
    }
  }
  return {
    options: { json, port },
    subcommand: positional[0],
    positional: positional.slice(1),
  };
}

async function readOperatorToken(): Promise<string | undefined> {
  try {
    const tokenPath = rolePath(P2P_ROLES.BUYER, PAID_BUYER.tokenFile);
    return await paidToken(tokenPath);
  } catch {
    return undefined;
  }
}

async function fetchStatus(
  baseUrl: string,
  token: string,
): Promise<BuyerStatus | undefined> {
  try {
    const response = await fetch(`${baseUrl}${STATUS_PATH}`, {
      headers: { authorization: `Bearer ${token}` },
      signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
    });
    if (!response.ok) return undefined;
    return (await response.json()) as BuyerStatus;
  } catch {
    return undefined;
  }
}

async function apiKeysRequest(
  baseUrl: string,
  token: string,
  method: 'GET' | 'POST',
  body?: Record<string, unknown>,
  policyId?: string,
): Promise<unknown> {
  const headers: Record<string, string> = {
    authorization: `Bearer ${token}`,
  };
  if (method === 'POST') {
    headers['content-type'] = 'application/json';
    if (policyId) headers['if-match'] = `"${policyId}"`;
  }
  const response = await fetch(`${baseUrl}${API_KEYS_PATH}`, {
    method,
    headers,
    ...(body ? { body: JSON.stringify(body) } : {}),
    signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
  });
  if (!response.ok) {
    const text = await response.text();
    throw new Error(`HTTP ${response.status}: ${text}`);
  }
  return response.json();
}

function showKeyList(ux: Ux, data: unknown): void {
  const snapshot = (data as { snapshot?: { keys?: ApiKeyEntry[] } }).snapshot;
  const keys = snapshot?.keys ?? [];
  if (keys.length === 0) {
    process.stdout.write(ux.dim('No API keys yet.\n'));
    return;
  }
  process.stdout.write(`${ux.info('API Keys')}\n`);
  for (const entry of keys) {
    const status = entry.revoked
      ? ux.error('revoked')
      : ux.success('active');
    process.stdout.write(
      `  ${ux.bold(entry.name)} ${ux.dim(`(${entry.id.slice(0, KEY_ID_PREFIX_LENGTH)}...)`)} ${status}\n`,
    );
    process.stdout.write(
      `    ${ux.dim('Limit:')} ${entry.limitAtomic} ${ux.dim('Spent:')} ${entry.spentAtomic}\n`,
    );
  }
}

function reportKeysError(ux: Ux, error: unknown, action: string): void {
  console.error(
    ux.error(
      `Could not ${action}. Is the buyer running? Start it with \`gyblos buyer start\`.`,
    ),
  );
  if (error instanceof Error) console.error(ux.dim(error.message));
  process.exitCode = EXIT.failure;
}

async function handleList(
  ux: Ux,
  baseUrl: string,
  token: string,
  json: boolean,
): Promise<void> {
  try {
    const data = await apiKeysRequest(baseUrl, token, 'GET');
    if (json) {
      process.stdout.write(`${JSON.stringify(data)}\n`);
    } else {
      showKeyList(ux, data);
    }
  } catch (error) {
    reportKeysError(ux, error, 'list keys');
  }
}

async function handleCreate(
  ux: Ux,
  baseUrl: string,
  token: string,
  positional: string[],
  json: boolean,
): Promise<void> {
  const name = positional[0];
  if (!name) {
    console.error('Usage: gyblos buyer keys create <name> [--limit <usdc>]');
    process.exitCode = EXIT.failure;
    return;
  }

  const limitIndex = positional.indexOf('--limit');
  const limitUsdc =
    limitIndex >= 0 && limitIndex + 1 < positional.length
      ? positional[limitIndex + 1]
      : '0';
  const limitAtomic = (
    BigInt(Math.floor(Number(limitUsdc) * USDC_ATOMIC_PER_USDC))
  ).toString();

  try {
    const status = await fetchStatus(baseUrl, token);
    const policyId = status?.policy?.policyId;
    const data = (await apiKeysRequest(
      baseUrl,
      token,
      'POST',
      { action: 'create', name, limitAtomic },
      policyId,
    )) as { created?: { id: string; secret: string } };

    if (!data.created) {
      console.error(ux.error('Key creation failed.'));
      process.exitCode = EXIT.failure;
      return;
    }

    if (json) {
      process.stdout.write(`${JSON.stringify(data)}\n`);
    } else {
      void copyToClipboard(data.created.secret);
      process.stdout.write(
        `\n${ux.box([
          '  API key created!',
          '',
          `  Name:   ${name}`,
          `  Key:    ${data.created.secret}`,
          `  Limit:  ${limitUsdc} USDC`,
          '',
          '  (copied to clipboard — shown only once)',
        ])}\n`,
      );
    }
  } catch (error) {
    reportKeysError(ux, error, 'create key');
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
  if (!id) {
    console.error('Usage: gyblos buyer keys revoke <id>');
    process.exitCode = EXIT.failure;
    return;
  }

  try {
    const status = await fetchStatus(baseUrl, token);
    const policyId = status?.policy?.policyId;
    await apiKeysRequest(
      baseUrl,
      token,
      'POST',
      { action: 'revoke', id },
      policyId,
    );

    if (json) {
      process.stdout.write(`${JSON.stringify({ revoked: id })}\n`);
    } else {
      process.stdout.write(ux.success(`Key ${id} revoked.\n`));
    }
  } catch (error) {
    reportKeysError(ux, error, 'revoke key');
  }
}

export async function keysCommand(argv: readonly string[]): Promise<void> {
  const { options, subcommand, positional } = parseKeysArgs(argv);
  const ux = createUx({ json: options.json, isTTY: process.stdout.isTTY });
  const baseUrl = `http://127.0.0.1:${options.port}`;

  if (!subcommand) {
    console.error(USAGE);
    process.exitCode = EXIT.failure;
    return;
  }

  const token = await readOperatorToken();
  if (!token) {
    console.error(
      ux.error('No operator token found. Run `gyblos buyer init` first.'),
    );
    process.exitCode = EXIT.failure;
    return;
  }

  if (subcommand === 'list') {
    await handleList(ux, baseUrl, token, options.json);
    return;
  }
  if (subcommand === 'create') {
    await handleCreate(ux, baseUrl, token, positional, options.json);
    return;
  }
  if (subcommand === 'revoke') {
    await handleRevoke(ux, baseUrl, token, positional, options.json);
    return;
  }

  console.error(USAGE);
  process.exitCode = EXIT.failure;
}
