import { Hono } from 'hono';

import {
  ACTIVITY,
  COMMANDS,
  CONSOLE_HEADER,
  ERRORS,
  FUNDING,
  LIMITS,
  PATHS,
  PROVIDERS,
  STATUS,
  type Activity,
  type Funding,
} from '../constants';
import { limitedText, parseJson, record, selectModel } from '../contract';
import {
  auth,
  begin,
  browser,
  complete,
  identify,
  type GatewayContext,
  type Scope,
} from './auth';
import { afterLogin, collect, consent, offered } from './consent';
import { checkOrder, createOrder, credits, webhook } from './credits';
import { payload, problem, reject, responseError } from './http';
import { chat } from './inference';
import { issue, revoke } from './manage';
import { beginObservation, observed } from './observation';
import { activity, claimResult, connection } from './outcomes';
import { managedCatalog } from './pool';
import { summary } from './store';
import type { GatewayEnv, GatewayPorts, Principal } from './types';
import { accessOptions, finishWeb, startWeb } from './web-login';

export type { GatewayEnv, GatewayPorts } from './types';

async function catalog(context: Scope, actor: Principal, ports: GatewayPorts) {
  const data: {
    id: string;
    object: string;
    owned_by: string;
    created: number;
    funding: Funding;
  }[] = [];
  let connected = false;
  let loginRequired = false;
  const { account } = actor;
  const buyer = 'secret' in account;
  if (buyer)
    try {
      const response = await ports.bridge(
        account,
        COMMANDS.MODELS,
        {},
        context.req.raw.signal,
      );
      loginRequired = response.status === STATUS.AUTH;
      const result = parseJson(await limitedText(response, LIMITS.console));
      if (response.ok && record(result) && Array.isArray(result.models)) {
        for (const model of result.models) {
          if (!record(model) || typeof model.trial !== 'boolean') continue;
          const { id } = model;
          if (
            typeof id === 'string' &&
            selectModel(id).provider === PROVIDERS.GYBLOS
          )
            data.push({
              id,
              object: 'model',
              owned_by: PROVIDERS.GYBLOS,
              funding: model.trial ? FUNDING.WELCOME : FUNDING.FREE,
              created: 0,
            });
        }
        connected = true;
      }
    } catch {
      connected = false;
    }
  data.push(...managedCatalog(context.env, actor));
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
          funding: FUNDING.EXTERNAL,
          created: 0,
        });
    }
  }
  return context.json({
    object: 'list',
    data,
    connected,
    loginRequired,
    ...(!buyer && { buyer: false }),
  });
}
async function trial(context: Scope, ports: GatewayPorts, claim: boolean) {
  const user = await browser(context);
  if (!('secret' in user.account))
    return reject(ERRORS.DENIED, STATUS.FORBIDDEN);
  if (claim && (await payload(context.req.raw)).confirm !== true)
    return reject();
  let result: Activity = ACTIVITY.unavailable;
  try {
    const response = await ports.bridge(
      user.account,
      claim ? COMMANDS.CLAIM : COMMANDS.TRIAL,
      {},
      context.req.raw.signal,
    );
    if (response.status === STATUS.AUTH) {
      result = ACTIVITY.login;
      return problem(ERRORS.LOGIN, STATUS.DOWN);
    }
    if (!response.ok) return problem(ERRORS.UNAVAILABLE, STATUS.DOWN);
    const body = parseJson(await limitedText(response, LIMITS.console));
    if (!record(body)) return reject(ERRORS.UNAVAILABLE, STATUS.DOWN);
    result = claimResult(body.state, body.existing);
    return context.json({
      state: body.state,
      remaining: body.remaining,
      expires: body.expires,
      models: body.models,
    });
  } finally {
    if (claim) activity(context, ports, user, result);
  }
}
function measureRequests(ports: GatewayPorts) {
  return async function measured(context: Scope) {
    const observation = beginObservation(context.env, ports);
    const actor =
      context.req.path === PATHS.play
        ? await browser(context)
        : await identify(context);
    const models = context.req.path === PATHS.models;
    return observed(observation, actor, models, () =>
      models
        ? catalog(context, actor, ports)
        : chat(context, actor, ports, observation),
    );
  };
}
function registerConsoleAuth(app: Hono<GatewayContext>, ports: GatewayPorts) {
  app.get(PATHS.device, (context) =>
    context.json({ ...accessOptions(context.env), ...offered(context.env) }),
  );
  app.on(['GET', 'POST'], PATHS.consent, consent);
  app.post(PATHS.events, collect);
  app.post(PATHS.github, startWeb);
  app.get(PATHS.githubCallback, (context) => finishWeb(context, ports));
  app.post(PATHS.device, (context) => begin(context, ports));
  app.post(PATHS.login, (context) => complete(context, ports));
  app.post(PATHS.signout, async (context) => {
    await browser(context);
    return auth(context.env).api.signOut({
      headers: context.req.raw.headers,
      asResponse: true,
    });
  });
  app.get(PATHS.summary, async (context) =>
    context.json({
      ...(await summary(context.env, await browser(context))),
      ...offered(context.env),
    }),
  );
}
export function createGateway(ports: GatewayPorts) {
  const app = new Hono<GatewayContext>();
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
      !(
        context.req.path === PATHS.githubCallback &&
        context.req.method === 'GET'
      ) &&
      (context.req.header(CONSOLE_HEADER) !== '1' ||
        (context.req.method !== 'GET' &&
          context.req.header('origin') !== context.env.ORIGIN))
    )
      return problem(ERRORS.DENIED, STATUS.FORBIDDEN);
    await next();
    afterLogin(context, ports);
    context.header('cache-control', 'no-store');
    context.header('x-content-type-options', 'nosniff');
    context.header('referrer-policy', 'no-referrer');
  });
  app.on('GET', [PATHS.health, PATHS.apiHealth], (context) =>
    context.json({ ok: true }),
  );
  registerConsoleAuth(app, ports);
  app.get(PATHS.credits, credits);
  app.post(PATHS.topups, (context) => createOrder(context, ports));
  app.post(PATHS.checkTopup, (context) => checkOrder(context, ports));
  app.post(PATHS.stripe, (context) => webhook(context, ports));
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
    connection(context, ports, await browser(context), false),
  );
  app.post(PATHS.connect + '/delete', async (context) =>
    connection(context, ports, await browser(context), true),
  );
  const measured = measureRequests(ports);
  app.post(PATHS.play, measured);
  app.get(PATHS.models, measured);
  app.post(PATHS.chat, measured);
  app.notFound(() => problem(ERRORS.MISSING, STATUS.MISSING));
  app.onError((error) => responseError(error));
  return app;
}
