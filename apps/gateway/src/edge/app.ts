import { Hono } from 'hono';

import {
  COMMANDS,
  CONSOLE_HEADER,
  ERRORS,
  LIMITS,
  PATHS,
  PROVIDERS,
  STATUS,
} from '../constants';
import {
  limitedText,
  parseAccounts,
  parseJson,
  record,
  selectModel,
} from '../contract';
import { auth, begin, browser, complete, identify, type Scope } from './auth';
import { payload, problem, reject, responseError } from './http';
import { chat } from './inference';
import { connect, disconnect, issue, revoke } from './manage';
import { summary } from './store';
import type { GatewayEnv, GatewayPorts, Principal } from './types';

export type { GatewayEnv, GatewayPorts } from './types';

async function catalog(context: Scope, actor: Principal, ports: GatewayPorts) {
  const data: {
    id: string;
    object: string;
    owned_by: string;
    created: number;
  }[] = [];
  let connected = false;
  try {
    const response = await ports.bridge(
      actor.account,
      COMMANDS.MODELS,
      {},
      context.req.raw.signal,
    );
    const result = parseJson(await limitedText(response, LIMITS.console));
    if (response.ok && record(result) && Array.isArray(result.models)) {
      for (const id of result.models) {
        if (
          typeof id === 'string' &&
          selectModel(id).provider === PROVIDERS.GYBLOS
        )
          data.push({
            id,
            object: 'model',
            owned_by: PROVIDERS.GYBLOS,
            created: 0,
          });
      }
      connected = true;
    }
  } catch {
    connected = false;
  }
  if (actor.external) {
    const result = await context.env.DB.prepare(
      'SELECT provider,model FROM connections WHERE owner=?',
    )
      .bind(actor.owner)
      .all();
    for (const row of result.results) {
      if (typeof row.provider === 'string' && typeof row.model === 'string')
        data.push({
          id: row.provider + '/' + row.model,
          object: 'model',
          owned_by: row.provider,
          created: 0,
        });
    }
  }
  return context.json({ object: 'list', data, connected });
}
async function trial(context: Scope, ports: GatewayPorts, claim: boolean) {
  const user = await browser(context);
  if (claim && (await payload(context.req.raw)).confirm !== true)
    return reject();
  const response = await ports.bridge(
    user.account,
    claim ? COMMANDS.CLAIM : COMMANDS.TRIAL,
    {},
    context.req.raw.signal,
  );
  if (!response.ok) return problem(ERRORS.UNAVAILABLE, STATUS.DOWN);
  const body = parseJson(await limitedText(response, LIMITS.console));
  if (!record(body)) return reject(ERRORS.UNAVAILABLE, STATUS.DOWN);
  return context.json({
    state: body.state,
    remaining: body.remaining,
    expires: body.expires,
    models: body.models,
  });
}
export function createGateway(ports: GatewayPorts) {
  const app = new Hono<{ Bindings: GatewayEnv }>();
  app.use('*', async (context, next) => {
    const origin = new URL(context.req.url).origin;
    if (
      origin !== context.env.ORIGIN &&
      !(
        origin === context.env.API_ORIGIN && context.req.path.startsWith('/v1/')
      )
    )
      return problem(ERRORS.MISSING, STATUS.MISSING);
    if (
      context.req.path.startsWith('/api/') &&
      (context.req.header(CONSOLE_HEADER) !== '1' ||
        (context.req.method !== 'GET' &&
          context.req.header('origin') !== context.env.ORIGIN))
    )
      return problem(ERRORS.DENIED, STATUS.FORBIDDEN);
    await next();
    context.header('cache-control', 'no-store');
    context.header('x-content-type-options', 'nosniff');
    context.header('referrer-policy', 'no-referrer');
  });
  app.get(PATHS.health, (context) => context.json({ ok: true }));
  app.get(PATHS.device, (context) =>
    context.json({ multiple: parseAccounts(context.env.ACCOUNTS).length > 1 }),
  );
  app.post(PATHS.device, (context) => begin(context, ports));
  app.post(PATHS.login, (context) => complete(context, ports));
  app.post(PATHS.signout, (context) =>
    auth(context.env).api.signOut({
      headers: context.req.raw.headers,
      asResponse: true,
    }),
  );
  app.get(PATHS.summary, async (context) =>
    context.json(await summary(context.env, await browser(context))),
  );
  app.get(PATHS.availability, async (context) =>
    catalog(context, await browser(context), ports),
  );
  app.get(PATHS.trial, (context) => trial(context, ports, false));
  app.post(PATHS.trial, (context) => trial(context, ports, true));
  app.post(PATHS.keys, async (context) =>
    issue(context, await browser(context)),
  );
  app.post(PATHS.keys + '/revoke', async (context) =>
    revoke(context, await browser(context)),
  );
  app.post(PATHS.connect, async (context) =>
    connect(context, await browser(context)),
  );
  app.post(PATHS.connect + '/delete', async (context) =>
    disconnect(context, await browser(context)),
  );
  app.post(PATHS.play, async (context) =>
    chat(context, await browser(context), ports),
  );
  app.get(PATHS.models, async (context) =>
    catalog(context, await identify(context), ports),
  );
  app.post(PATHS.chat, async (context) =>
    chat(context, await identify(context), ports),
  );
  app.notFound(() => problem(ERRORS.MISSING, STATUS.MISSING));
  app.onError((error) => responseError(error));
  return app;
}
