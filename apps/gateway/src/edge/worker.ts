import type { ExecutionContext } from 'hono';

import {
  BUS,
  ERRORS,
  LIMITS,
  MESSAGES_KEY,
  OBSERVATION,
  PATHS,
  PRODUCT,
  STATUS,
  UPGRADE,
} from '../constants';
import { record } from '../contract';
import { RECEIPT_RECOVERY } from '../managed-constants';
import { createGateway, type GatewayEnv } from './app';
import { bridgePort, buyerAccess, pairBuyer, type Channels } from './broker';
import { reconcileTopups } from './credits';
import { problem } from './http';
import { prepareGateway } from './operator';
import { resumeProduct, syncProduct } from './product-sync';
import { recheckReceipts } from './recheck';
import { day, expire } from './store';

export { BuyerBridge } from './durable';

interface Bindings extends GatewayEnv {
  PREVIOUS_CONSOLE_ORIGIN?: string;
  HOSTS: Channels;
  LOGIN_LIMITER: {
    limit: (input: { key: string }) => Promise<{ success: boolean }>;
  };
  ASSETS: { fetch: (incoming: Request) => Promise<Response> };
}
const security =
  "default-src 'none'; base-uri 'none'; script-src 'self'; style-src 'self'; img-src 'self' data:; font-src 'self'; connect-src 'self'; object-src 'none'; frame-ancestors 'none'; form-action 'self'";
async function assets(incoming: Request, bindings: Bindings) {
  const response = await bindings.ASSETS.fetch(incoming);
  const headers = new Headers(response.headers);
  headers.set('content-security-policy', security);
  headers.set('x-frame-options', 'DENY');
  headers.set('x-content-type-options', 'nosniff');
  headers.set('referrer-policy', 'no-referrer');
  headers.set('permissions-policy', 'geolocation=(),camera=(),microphone=()');
  const html = headers.get('content-type')?.startsWith('text/html');
  headers.set('cache-control', html ? 'no-cache, no-transform' : 'no-cache');
  return new Response(response.body, { status: response.status, headers });
}
function movedConsole(request: Request, url: URL, bindings: Bindings) {
  const { ORIGIN: target, API_ORIGIN, PREVIOUS_CONSOLE_ORIGIN } = bindings;
  if (
    url.origin !== PREVIOUS_CONSOLE_ORIGIN ||
    url.origin === target ||
    url.origin === API_ORIGIN ||
    url.pathname !== '/' ||
    url.search ||
    !['GET', 'HEAD'].includes(request.method) ||
    request.headers.has('authorization') ||
    request.headers.has(MESSAGES_KEY) ||
    request.headers.has('upgrade') ||
    !target.startsWith('https://') ||
    new URL(target).origin !== target
  )
    return;
  return new Response(null, {
    status: STATUS.FOUND,
    headers: {
      location: target + '/',
      'cache-control': 'no-store',
      'referrer-policy': 'no-referrer',
    },
  });
}
async function serve(
  request: Request,
  bindings: Bindings,
  context?: ExecutionContext,
) {
  const url = new URL(request.url);
  const moved = movedConsole(request, url, bindings);
  if (moved) return moved;
  const metrics = hooks(bindings, context);
  const { origin, pathname } = url;
  if (pathname === PATHS.bridge && origin === bindings.ORIGIN) {
    const capacity = request.headers.get(BUS.CAPACITY);
    const line = request.headers.get('authorization') ?? undefined;
    const id = await buyerAccess(
      bindings.ACCOUNTS,
      request.headers.get(BUS.ACCOUNT),
      line,
      bindings,
      capacity,
    );
    if (
      !line ||
      !id ||
      request.method !== 'GET' ||
      request.headers.get('upgrade')?.toLowerCase() !== UPGRADE
    )
      return problem(ERRORS.MISSING, STATUS.MISSING);
    return pairBuyer(
      bindings.HOSTS,
      id,
      capacity,
      line,
      request.headers.get(BUS.MASK_SCOPES) === BUS.maskVersion,
    );
  }
  if (
    origin === bindings.ORIGIN &&
    ['GET', 'HEAD'].includes(request.method) &&
    pathname !== PATHS.health &&
    pathname !== PATHS.stripe &&
    !pathname.startsWith('/api/') &&
    !pathname.startsWith('/v1/')
  )
    return assets(request, bindings);
  const billing = pathname === PATHS.topups || pathname === PATHS.checkTopup;
  if (
    (((pathname === PATHS.device || pathname === PATHS.github || billing) &&
      request.method === 'POST') ||
      (pathname === PATHS.githubCallback && request.method === 'GET')) &&
    origin === bindings.ORIGIN
  ) {
    const key = request.headers.get('cf-connecting-ip') ?? 'local';
    if (
      !(
        await bindings.LOGIN_LIMITER.limit({
          key: pathname === PATHS.device ? key : pathname + '/' + key,
        })
      ).success
    )
      return problem(ERRORS.RATE, STATUS.BUSY);
  }
  const app = createGateway({
    metrics,
    waitUntil: context ? (task) => context.waitUntil(task) : undefined,
    bridge: bridgePort(bindings.HOSTS, bindings),
    upstream: (incoming) => fetch(incoming),
  });
  return app.fetch(request, bindings, context);
}
function hooks(bindings: Bindings, context?: ExecutionContext) {
  if (bindings.INFERENCE_METRICS !== OBSERVATION.enabled || !context)
    return undefined;
  try {
    return {
      arrived: performance.now(),
      now: () => performance.now(),
      waitUntil: (task: Promise<unknown>) => context.waitUntil(task),
    };
  } catch {
    return undefined;
  }
}
export default {
  async fetch(
    incoming: Request,
    bindings: Bindings,
    context?: ExecutionContext,
  ) {
    try {
      return await serve(incoming, bindings, context);
    } catch {
      return problem(ERRORS.FAILED, STATUS.SERVER);
    }
  },
  async queue(
    batch: { messages: readonly { body: unknown }[] },
    bindings: GatewayEnv,
  ) {
    if (
      bindings.ANALYTICS_QUEUE &&
      batch.messages.some(({ body }) => body === PRODUCT.resume)
    )
      await resumeProduct(bindings, Date.now());
  },
  async scheduled(event: unknown, bindings: Bindings) {
    const now = Date.now();
    if (record(event) && event.cron === PRODUCT.cron) {
      await syncProduct(bindings, now);
      return prepareGateway(bindings, now);
    }
    if (record(event) && event.cron === RECEIPT_RECOVERY.cron)
      return recheckReceipts(
        bindings,
        bridgePort(bindings.HOSTS, bindings),
        now,
      );
    const jobs = await Promise.allSettled([
      expire(bindings.DB, now),
      Promise.resolve()
        .then(() =>
          bindings.DB.prepare('DELETE FROM inference_access WHERE day<?')
            .bind(day(now) - (LIMITS.month - 1) * LIMITS.day)
            .run(),
        )
        .catch(() => undefined),
      reconcileTopups(
        bindings,
        {
          bridge: bridgePort(bindings.HOSTS, bindings),
          upstream: (request) => fetch(request),
        },
        now,
      ),
    ]);
    for (const job of jobs) if (job.status === 'rejected') throw job.reason;
  },
};
