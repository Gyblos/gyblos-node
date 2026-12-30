import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { createServer } from 'node:http';

import { LOCALHOST } from '@gyblos/config';
import type { acceptanceIssuer } from '@gyblos/lab-harness/acceptance/buyer-session';
import {
  BUYER_AUTH_ERRORS,
  BUYER_AUTH_LIMITS,
  BUYER_AUTH_STATUS,
  BUYER_AUTH_ROUTES as ROUTES,
} from '@gyblos/protocol/buyer-auth';

export const JOURNEY_ACCOUNT = '42';
const TOKEN_BYTES = 32;
const DEVICE_SECONDS = 600;

type Issuer = ReturnType<typeof acceptanceIssuer>;

export async function journeyAuth(issuer: Issuer, now: () => number) {
  const devices = new Map<string, string>();
  const sessions = new Map<string, string>();
  const requests: string[] = [];
  const secret = () => randomBytes(TOKEN_BYTES).toString('hex');
  async function session(nodeId: string | undefined) {
    if (!nodeId) return { error: BUYER_AUTH_ERRORS.UNAUTHORIZED };
    const refreshToken = secret();
    sessions.set(refreshToken, nodeId);
    return {
      status: BUYER_AUTH_STATUS.AUTHORIZED,
      accountId: JOURNEY_ACCOUNT,
      refreshToken,
      refreshExpiresAt: now() + BUYER_AUTH_LIMITS.refreshMs,
      ...(await issuer.issue(nodeId, now())),
    };
  }
  async function answer(route: string, body: Map<string, unknown>) {
    const text = (name: string) => String(body.get(name));
    switch (route) {
      case ROUTES.START: {
        const deviceToken = secret();
        devices.set(deviceToken, text('buyerNodeId'));
        return {
          deviceToken,
          userCode: 'DEMO-TEST',
          verificationUri: BUYER_AUTH_LIMITS.verificationUri,
          expiresIn: DEVICE_SECONDS,
          interval: 1,
        };
      }
      case ROUTES.COMPLETE:
        return session(devices.get(text('deviceToken')));
      case ROUTES.REFRESH:
        return session(sessions.get(text('refreshToken')));
      case ROUTES.LOGOUT:
        return { revoked: true };
      case ROUTES.CREDIT_STATUS:
        return { status: 'other' };
      default:
        return { error: BUYER_AUTH_ERRORS.UNAVAILABLE };
    }
  }
  const server = createServer((incoming, outgoing) => {
    void (async () => {
      const parts: Buffer[] = [];
      for await (const part of incoming) {
        assert.ok(Buffer.isBuffer(part));
        parts.push(part);
      }
      const route = incoming.url ?? '';
      requests.push(route);
      const reply = await answer(
        route,
        new Map(
          Object.entries(JSON.parse(Buffer.concat(parts).toString('utf8'))),
        ),
      );
      outgoing.writeHead('error' in reply ? 503 : 200, {
        'content-type': 'application/json',
      });
      outgoing.end(JSON.stringify(reply));
    })().catch(() => outgoing.writeHead(400).end());
  });
  await new Promise<void>((resolve) => server.listen(0, LOCALHOST, resolve));
  const location = server.address();
  assert.ok(location && typeof location !== 'string');
  return {
    url: `http://${LOCALHOST}:${location.port}`,
    requests: () => [...requests],
    async close() {
      server.closeAllConnections();
      await new Promise<void>((resolve) => server.close(() => resolve()));
    },
  };
}
