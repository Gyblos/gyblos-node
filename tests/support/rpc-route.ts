import { generateKeyPairSync, sign } from 'node:crypto';

import { rpcTokenSource } from '@gyblos/buyer/rpc-route';
import {
  issueBuyerRpcAccess,
  type BuyerAuthKey,
} from '@gyblos/protocol/buyer-auth';

export const nodeId = 'ab'.repeat(32);
export const refreshToken = 'cd'.repeat(32);
export const clock = 1_800_000_000_000;
const pair = generateKeyPairSync('ed25519');
export const key: BuyerAuthKey = {
  kid: 'test-kid',
  publicKey: Buffer.from(
    pair.publicKey.export({ format: 'jwk' }).x!,
    'base64url',
  ).toString('hex'),
};
export const signer = async (bytes: Uint8Array) =>
  new Uint8Array(sign(null, bytes, pair.privateKey));
export const issue = (at: number, node = nodeId) =>
  issueBuyerRpcAccess(key.kid, node, '42', at, signer);
export const body = '{"jsonrpc":"2.0","id":1,"method":"getSlot","params":[]}';

export function tokens(options: { node?: string; fail?: boolean } = {}) {
  const state = { now: clock, calls: [] as unknown[], reports: 0 };
  const source = rpcTokenSource({
    session: async () => ({ refreshToken, refreshExpiresAt: clock + 1e9 }),
    request: async (route, payload) => {
      state.calls.push([route, payload]);
      if (options.fail) throw new Error('UNAVAILABLE');
      return issue(state.now, options.node);
    },
    nodeId,
    keys: [key],
    now: () => state.now,
    report: () => {
      state.reports++;
    },
  });
  return { state, source };
}

export const settle = () => new Promise((resolve) => setTimeout(resolve, 20));

export async function until(check: () => unknown, limitMs = 5_000) {
  const deadline = Date.now() + limitMs;
  while (!(await check())) {
    if (Date.now() > deadline) throw new Error('Condition not reached.');
    await new Promise((resolve) => setTimeout(resolve, 5));
  }
}
