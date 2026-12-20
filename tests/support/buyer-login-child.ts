import assert from 'node:assert/strict';

import { BUYER_AUTH_ORIGIN } from '@gyblos/config/buyer-auth';
import { run } from '@gyblos/node-app/entry';
import {
  BUYER_AUTH_ERRORS,
  BUYER_AUTH_LIMITS,
  BUYER_AUTH_ROUTES,
} from '@gyblos/protocol/buyer-auth';

Object.defineProperty(process.stdin, 'isTTY', { value: true });
Object.defineProperty(process.stderr, 'isTTY', { value: true });
const requests: string[] = [];
const start = BUYER_AUTH_ORIGIN + BUYER_AUTH_ROUTES.START;
const complete = BUYER_AUTH_ORIGIN + BUYER_AUTH_ROUTES.COMPLETE;
globalThis.fetch = async (input) => {
  const url = String(input);
  requests.push(url);
  if (url === start)
    return Response.json({
      deviceToken: 'ab'.repeat(32),
      userCode: 'DEMO-TEST',
      verificationUri: BUYER_AUTH_LIMITS.verificationUri,
      expiresIn: 60,
      interval: 1,
    });
  return Response.json({ error: BUYER_AUTH_ERRORS.DENIED }, { status: 403 });
};
await run(['buyer', 'login']);
assert.deepEqual(requests, [start, complete]);
assert.equal(process.exitCode, 1);
process.exitCode = 0;
