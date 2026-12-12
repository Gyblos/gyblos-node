import { Hono, type Context } from 'hono';

import { ipKey } from '@gyblos/runtime/ip-key';
import { errorResponse } from '@gyblos/worker/envelope';
import { allowed } from '@gyblos/worker/rate-limit';

import { completeClaim, startClaim } from './claims';
import { CREDIT_CODES, CREDIT_PATHS, CREDIT_STATUS } from './constants';
import { readyDeps, type CreditsDeps, type CreditsReady } from './deps';
import { GithubUnavailableError } from './github';
import { readJsonBody, Refusal, refuse, requireHttps } from './http';
import { report, reserve } from './usage';

export type { CreditsDeps } from './deps';

function failure(error: Error, context: Context) {
  if (error instanceof Refusal)
    return errorResponse(context, error.code, error.status);
  if (error instanceof GithubUnavailableError)
    return errorResponse(
      context,
      CREDIT_CODES.GITHUB_UNAVAILABLE,
      CREDIT_STATUS.SERVICE_UNAVAILABLE,
    );
  return errorResponse(
    context,
    CREDIT_CODES.UNAVAILABLE,
    CREDIT_STATUS.SERVICE_UNAVAILABLE,
  );
}

function requireReady(ready: CreditsReady | null): CreditsReady {
  if (ready === null)
    refuse(CREDIT_STATUS.SERVICE_UNAVAILABLE, CREDIT_CODES.UNAVAILABLE);
  return ready;
}

async function limitByIp(deps: CreditsReady, context: Context) {
  if (!deps.limiters.ip)
    refuse(CREDIT_STATUS.SERVICE_UNAVAILABLE, CREDIT_CODES.UNAVAILABLE);
  const key = ipKey(context.req.header('cf-connecting-ip'));
  if (!(await allowed(deps.limiters.ip, key)))
    refuse(CREDIT_STATUS.TOO_MANY_REQUESTS, CREDIT_CODES.RATE_LIMITED);
}

export function createCreditsApp(deps: CreditsDeps) {
  const ready = readyDeps(deps);
  const app = new Hono();
  app.onError((error, context) => failure(error, context));
  app.notFound((context) =>
    errorResponse(context, CREDIT_CODES.NOT_FOUND, CREDIT_STATUS.NOT_FOUND),
  );
  app.use('*', async (context, next) => {
    requireHttps(context.req.url);
    await next();
  });
  app.post(CREDIT_PATHS.CLAIM_START, async (context) => {
    const deps = requireReady(ready);
    await limitByIp(deps, context);
    const body = await readJsonBody(context.req.raw);
    return context.json(await startClaim(deps, body));
  });
  app.post(CREDIT_PATHS.CLAIM_COMPLETE, async (context) => {
    const deps = requireReady(ready);
    await limitByIp(deps, context);
    const body = await readJsonBody(context.req.raw);
    return context.json(await completeClaim(deps, body));
  });
  app.post(CREDIT_PATHS.RESERVE, async (context) => {
    const deps = requireReady(ready);
    const body = await readJsonBody(context.req.raw);
    return context.json(await reserve(deps, body));
  });
  app.post(CREDIT_PATHS.REPORT, async (context) => {
    const deps = requireReady(ready);
    const body = await readJsonBody(context.req.raw);
    return context.json(await report(deps, body));
  });
  return app;
}
