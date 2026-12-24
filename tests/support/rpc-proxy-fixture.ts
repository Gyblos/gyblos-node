import { generateKeyPairSync, sign } from 'node:crypto';

import { RPC_PROXY_LIMITS as LIMIT } from '@gyblos/config/rpc-proxy';
import {
  issueBuyerAccess,
  issueBuyerRpcAccess,
  type BuyerAuthKey,
} from '@gyblos/protocol/buyer-auth';
import { createRpcProxyApp, type RpcProxyDeps } from '@gyblos/rpc-proxy/app';

export const nodeId = 'de'.repeat(32);
export const accountId = '4242';
export const clock = 1_800_000_000_000;
export const url = 'https://rpc.gyblos.com/v1/mainnet';
export const upstreamUrl = 'https://provider.example/v2/secret-key-value';
export const answer = '{"jsonrpc":"2.0","id":7,"result":12345}';

export interface Call {
  url: string;
  init: RequestInit;
}

export function fixture(overrides: Partial<RpcProxyDeps> = {}) {
  const pair = generateKeyPairSync('ed25519');
  const jwk = pair.publicKey.export({ format: 'jwk' });
  const key: BuyerAuthKey = {
    kid: 'test-kid',
    publicKey: Buffer.from(jwk.x!, 'base64url').toString('hex'),
  };
  const signer = async (bytes: Uint8Array) =>
    new Uint8Array(sign(null, bytes, pair.privateKey));
  const calls: Call[] = [];
  const allow = { limit: async () => ({ success: true }) };
  const deps: RpcProxyDeps = {
    config: { upstreamUrl, dailyCap: 1000, accountDailyCap: 100 },
    keys: [key],
    limiters: { ip: allow, node: allow },
    budget: { take: async () => true },
    upstream: async (target, init) => {
      calls.push({ url: target, init });
      return new Response(answer, {
        status: 200,
        headers: { 'content-type': 'application/json' },
      });
    },
    now: () => clock,
    ...overrides,
  };
  async function token(at = clock, node = nodeId, account = accountId) {
    return (await issueBuyerRpcAccess(key.kid, node, account, at, signer))
      .rpcToken;
  }
  async function accessToken(at = clock, node = nodeId) {
    return (await issueBuyerAccess(key.kid, node, at, signer)).accessToken;
  }
  function call(
    body: unknown,
    options: { auth?: string | null; ip?: string; text?: string } = {},
  ) {
    const headers: Record<string, string> = {
      'content-type': 'application/json',
      'cf-connecting-ip': options.ip ?? '203.0.113.5',
    };
    if (options.auth !== null)
      headers.authorization = `Bearer ${options.auth ?? ''}`;
    return new Request(url, {
      method: 'POST',
      headers,
      body: options.text ?? JSON.stringify(body),
    });
  }
  return {
    app: (override: Partial<RpcProxyDeps> = {}) =>
      createRpcProxyApp({ ...deps, ...override }),
    deps,
    calls,
    token,
    accessToken,
    call,
  };
}

export const single = (method: string, id = 7, params: unknown[] = []) => ({
  jsonrpc: '2.0',
  id,
  method,
  params,
});

export async function body(response: Response) {
  return response.text();
}
