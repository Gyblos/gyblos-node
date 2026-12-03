import {
  LOCALHOST,
  PORTS,
  ROLE_DIRECTORIES,
  rolePathIn,
  type HomeEnvironment,
} from '@gyblos/config';
import { BUYER_API, parseBuyerApiPolicy } from '@gyblos/protocol/buyer-api';
import {
  BUYER_API_KEYS,
  BUYER_KEY_ACTION,
  BUYER_KEY_CODES,
  BuyerApiKeyError,
  parseBuyerApiKeysReply,
  type BuyerApiKeyCommand,
  type BuyerApiKeysSnapshot,
  type BuyerKeyCode,
} from '@gyblos/protocol/buyer-api-keys';

import {
  BUYER_KEY_OPERATION,
  BUYER_KEY_OPERATION_CODES,
  PAID_BUYER,
  type BuyerKeyOperationCode,
} from './constants';
import { existingPaidToken } from './paid-token';

export class BuyerKeyOperationError extends Error {
  constructor(readonly code: BuyerKeyOperationCode) {
    super(code);
    this.name = 'BuyerKeyOperationError';
  }
}

export interface BuyerKeyOperationOptions {
  environment: HomeEnvironment;
  fetch?: typeof fetch;
  port?: number;
}

interface Context {
  token: string;
  origin: string;
  fetcher: typeof fetch;
}

function operationFail(code: BuyerKeyOperationCode): never {
  throw new BuyerKeyOperationError(code);
}

async function context(options: BuyerKeyOperationOptions): Promise<Context> {
  const token = await existingPaidToken(
    rolePathIn(
      options.environment,
      ROLE_DIRECTORIES.buyer,
      PAID_BUYER.tokenFile,
    ),
  ).catch(() => undefined);
  if (!token) operationFail(BUYER_KEY_OPERATION_CODES.TOKEN_UNAVAILABLE);
  return {
    token,
    origin: `http://${LOCALHOST}:${options.port ?? PORTS.buyerProxy}`,
    fetcher: options.fetch ?? fetch,
  };
}

function serverCode(body: unknown): BuyerKeyCode | undefined {
  if (!body || typeof body !== 'object' || !('error' in body)) return undefined;
  const error = body.error;
  if (!error || typeof error !== 'object' || !('code' in error))
    return undefined;
  return Object.values(BUYER_KEY_CODES).find((code) => code === error.code);
}

async function responseJson(response: Response): Promise<unknown> {
  if (!response.body) operationFail(BUYER_KEY_OPERATION_CODES.REPLY_INVALID);
  const reader = response.body.getReader();
  const parts: Uint8Array[] = [];
  let size = 0;
  try {
    for (;;) {
      const part = await reader.read();
      if (part.done) break;
      size += part.value.byteLength;
      if (size > BUYER_API_KEYS.MAX_RESPONSE_BYTES)
        operationFail(BUYER_KEY_OPERATION_CODES.REPLY_INVALID);
      parts.push(part.value);
    }
  } catch (error) {
    if (error instanceof BuyerKeyOperationError) throw error;
    operationFail(BUYER_KEY_OPERATION_CODES.REPLY_INVALID);
  } finally {
    await reader.cancel().catch(() => undefined);
    reader.releaseLock();
  }
  try {
    return JSON.parse(
      new TextDecoder('utf-8', { fatal: true }).decode(Buffer.concat(parts)),
    );
  } catch {
    operationFail(BUYER_KEY_OPERATION_CODES.REPLY_INVALID);
  }
}

async function request(
  context: Context,
  path: string,
  init?: RequestInit,
): Promise<unknown> {
  let response: Response;
  try {
    response = await context.fetcher(context.origin + path, {
      ...init,
      redirect: 'error',
      signal: AbortSignal.timeout(BUYER_KEY_OPERATION.timeoutMs),
      headers: {
        authorization: `${PAID_BUYER.authScheme} ${context.token}`,
        ...(init?.body === undefined
          ? {}
          : { 'content-type': 'application/json' }),
        ...Object.fromEntries(new Headers(init?.headers).entries()),
      },
    });
  } catch {
    operationFail(BUYER_KEY_OPERATION_CODES.UNAVAILABLE);
  }
  const body = await responseJson(response);
  if (!response.ok) {
    const code = serverCode(body);
    if (code) throw new BuyerApiKeyError(code);
    if (response.status === 401 || response.status === 403)
      operationFail(BUYER_KEY_OPERATION_CODES.OPERATOR_UNAUTHORIZED);
    operationFail(BUYER_KEY_OPERATION_CODES.REPLY_INVALID);
  }
  return body;
}

function parseReply(body: unknown) {
  try {
    return parseBuyerApiKeysReply(body);
  } catch {
    operationFail(BUYER_KEY_OPERATION_CODES.REPLY_INVALID);
  }
}

export async function listBuyerKeys(
  options: BuyerKeyOperationOptions,
): Promise<BuyerApiKeysSnapshot> {
  const local = await context(options);
  return parseReply(await request(local, BUYER_API_KEYS.PATH)).snapshot;
}

async function policy(local: Context) {
  try {
    return parseBuyerApiPolicy(await request(local, BUYER_API.STATUS_PATH));
  } catch (error) {
    if (error instanceof BuyerKeyOperationError) throw error;
    operationFail(BUYER_KEY_OPERATION_CODES.REPLY_INVALID);
  }
}

async function change(
  options: BuyerKeyOperationOptions,
  command: BuyerApiKeyCommand,
) {
  const local = await context(options);
  const current = await policy(local);
  return parseReply(
    await request(local, BUYER_API_KEYS.PATH, {
      method: 'POST',
      headers: { 'if-match': JSON.stringify(current.policyId) },
      body: JSON.stringify(command),
    }),
  );
}

export async function createBuyerKey(
  options: BuyerKeyOperationOptions,
  name: string,
  limitAtomic: string,
) {
  return change(options, {
    action: BUYER_KEY_ACTION.CREATE,
    name,
    limitAtomic,
  });
}

export async function revokeBuyerKey(
  options: BuyerKeyOperationOptions,
  id: string,
) {
  return change(options, { action: BUYER_KEY_ACTION.REVOKE, id });
}
