import { Hono, type Context } from 'hono';

import {
  BUYER_AUTH_ERRORS as ERROR,
  parseBuyerAuthKeyId,
  BUYER_AUTH_ROUTES as ROUTE,
} from '@gyblos/protocol/buyer-auth';
import { publicHex, publicObject } from '@gyblos/protocol/public-validation';
import { ipKey } from '@gyblos/runtime/ip-key';
import { binding, isDatabase, isLimiter } from '@gyblos/worker/bindings';
import { errorResponse } from '@gyblos/worker/envelope';
import { allowed } from '@gyblos/worker/rate-limit';
import { isSecureRequest } from '@gyblos/worker/secure-request';

import {
  AUTH_CAUSE,
  AUTH_DIAGNOSTIC,
  AUTH_FLOW,
  AUTH_PHASE,
  AUTH_BINDINGS as BIND,
  AUTH_HTTP as HTTP,
} from './constants';
import type { GithubFetch } from './github';
import { AuthRefusal, bodyOf, invalid, unavailable } from './http';
import { readProof } from './proof';
import {
  authDb,
  complete,
  logout,
  refresh,
  removeExpired,
  rpc,
  start,
} from './sessions';
import { signingKey } from './tokens';
import { welcome } from './welcome';

function databaseOf(bindings: unknown) {
  const db = binding(bindings, BIND.DB);
  if (!isDatabase(db))
    return unavailable(AUTH_PHASE.CONFIG, AUTH_CAUSE.INVALID);
  return db;
}
function required(bindings: unknown, name: string) {
  const value = binding(bindings, name);
  if (typeof value !== 'string' || !value)
    return unavailable(AUTH_PHASE.CONFIG, AUTH_CAUSE.INVALID);
  return value;
}
function keyId(value: string) {
  try {
    return parseBuyerAuthKeyId(value);
  } catch {
    return unavailable(AUTH_PHASE.CONFIG, AUTH_CAUSE.INVALID);
  }
}
function readToken(value: unknown, field: string, logoutRequest = false) {
  try {
    const row = publicObject(value, logoutRequest ? [field, 'all'] : [field]);
    if (logoutRequest && typeof row.all !== 'boolean') return invalid();
    return {
      token: publicHex(row[field], AUTH_FLOW.tokenBytes),
      all: row.all === true,
    };
  } catch {
    return invalid();
  }
}

function failureResponse(error: Error, context: Context) {
  if (!(error instanceof AuthRefusal)) {
    console.warn(
      AUTH_DIAGNOSTIC.UNAVAILABLE,
      AUTH_PHASE.UNEXPECTED,
      AUTH_CAUSE.ERROR,
    );
    return errorResponse(context, ERROR.UNAVAILABLE, HTTP.UNAVAILABLE);
  }
  if (error.code === ERROR.UNAVAILABLE)
    console.warn(AUTH_DIAGNOSTIC.UNAVAILABLE, error.phase, error.cause);
  return errorResponse(context, error.code, error.status);
}

export function createAuthWorker(now: () => number, github: GithubFetch) {
  const app = new Hono();
  app.onError(failureResponse);
  app.notFound((context) =>
    errorResponse(context, ERROR.INVALID, HTTP.INVALID),
  );
  app.use('*', async (context, next) => {
    context.header('Cache-Control', 'no-store');
    if (!isSecureRequest(context.req.url, false, new Set<string>()))
      return invalid();
    const limiter = binding(context.env, BIND.LIMITER);
    if (!isLimiter(limiter))
      return unavailable(AUTH_PHASE.CONFIG, AUTH_CAUSE.INVALID);
    if (
      !(await allowed(limiter, ipKey(context.req.header('cf-connecting-ip'))))
    )
      throw new AuthRefusal(ERROR.RATE_LIMITED, HTTP.RATE_LIMITED);
    await next();
  });
  for (const path of Object.values(ROUTE)) {
    app.post(path, async (context) => {
      const bindings = context.env;
      const body = await bodyOf(context.req.raw);
      const db = authDb(databaseOf(bindings));
      if (path === ROUTE.LOGOUT) {
        const { token, all } = readToken(body, 'refreshToken', true);
        return context.json(await logout({ db, now }, token, all));
      }
      const nodeLimiter = binding(bindings, BIND.NODE_LIMITER);
      const accountLimiter = binding(bindings, BIND.ACCOUNT_LIMITER);
      if (!isLimiter(nodeLimiter) || !isLimiter(accountLimiter))
        return unavailable(AUTH_PHASE.CONFIG, AUTH_CAUSE.INVALID);
      const deps = {
        nodeLimiter,
        accountLimiter,
        db,
        now,
        github,
        kid: keyId(required(bindings, BIND.KID)),
        clientId: required(bindings, BIND.CLIENT),
        signer: await signingKey(required(bindings, BIND.SIGNING_KEY)),
      };
      switch (path) {
        case ROUTE.CREDIT_STATUS:
        case ROUTE.CREDIT_CLAIM: {
          const proof = readProof(body, 'refreshToken');
          const service = binding(bindings, BIND.CREDITS);
          return context.json(await welcome(deps, path, proof, service));
        }
        case ROUTE.START:
          return context.json(
            await start(deps, readToken(body, 'buyerNodeId').token),
          );
        case ROUTE.COMPLETE:
          return context.json(
            await complete(deps, readProof(body, 'deviceToken')),
          );
        case ROUTE.REFRESH:
          return context.json(
            await refresh(deps, readProof(body, 'refreshToken')),
          );
        case ROUTE.RPC:
          return context.json(await rpc(deps, readProof(body, 'refreshToken')));
      }
    });
  }
  return {
    async fetch(request: Request, bindings: unknown) {
      return app.fetch(request, bindings);
    },
    async scheduled(_event: unknown, bindings: unknown) {
      await removeExpired(databaseOf(bindings), now());
    },
  };
}
export default createAuthWorker(Date.now, (url, init) => fetch(url, init));
