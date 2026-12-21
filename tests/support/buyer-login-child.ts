import assert from 'node:assert/strict';

import { BUYER_AUTH_ORIGIN } from '@gyblos/config/buyer-auth';
import { run } from '@gyblos/node-app/entry';
import {
  BUYER_AUTH_ERRORS,
  BUYER_AUTH_LIMITS,
  BUYER_AUTH_ROUTES,
  BUYER_AUTH_STATUS,
  buyerProofBytes,
} from '@gyblos/protocol/buyer-auth';

const reply = process.env.BUYER_LOGIN_REPLY ?? BUYER_AUTH_ERRORS.UNAUTHORIZED;
const expiresIn = Number(process.env.BUYER_LOGIN_EXPIRES_IN ?? 60);
function replyStatus(code: string) {
  if (code === BUYER_AUTH_ERRORS.EXPIRED) return 410;
  if (code === BUYER_AUTH_ERRORS.DENIED) return 403;
  return 401;
}
Object.defineProperty(process.stdin, 'isTTY', { value: true });
Object.defineProperty(process.stderr, 'isTTY', { value: true });
let nodeId = '';
const requests: string[] = [];
const start = BUYER_AUTH_ORIGIN + BUYER_AUTH_ROUTES.START;
const complete = BUYER_AUTH_ORIGIN + BUYER_AUTH_ROUTES.COMPLETE;
globalThis.fetch = async (input, init) => {
  const url = String(input);
  requests.push(url);
  const body: Record<string, unknown> = JSON.parse(String(init?.body));
  if (url === start) {
    nodeId = String(body.buyerNodeId);
    return Response.json({
      deviceToken: 'ab'.repeat(32),
      userCode: 'DEMO-TEST',
      verificationUri: BUYER_AUTH_LIMITS.verificationUri,
      expiresIn,
      interval: 1,
    });
  }
  const key = await crypto.subtle.importKey(
    'raw',
    Buffer.from(nodeId, 'hex'),
    'Ed25519',
    false,
    ['verify'],
  );
  assert.ok(
    await crypto.subtle.verify(
      'Ed25519',
      key,
      Buffer.from(String(body.nodeProof), 'hex'),
      buyerProofBytes(BUYER_AUTH_ROUTES.COMPLETE, nodeId, 'ab'.repeat(32)),
    ),
  );
  requests.push('verified');
  if (reply === BUYER_AUTH_STATUS.PENDING)
    return Response.json({ status: BUYER_AUTH_STATUS.PENDING, interval: 1 });
  return Response.json({ error: reply }, { status: replyStatus(reply) });
};
await run(['buyer', 'login']);
assert.deepEqual(requests, [start, complete, 'verified']);
assert.equal(process.exitCode, 1);
process.exitCode = 0;
