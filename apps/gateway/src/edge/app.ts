import { Hono } from 'hono';

import {
  COMMANDS,
  CONSOLE_HEADER,
  ERRORS,
  FUNDING,
  LIMITS,
  PATHS,
  PROVIDERS,
  STATUS,
  type Funding,
} from '../constants';
import { limitedText, parseJson, record, selectModel } from '../contract';
import { auth, begin, browser, complete, identify, type Scope } from './auth';
import { clientFailure } from './clients';
import { checkOrder, createOrder, credits, webhook } from './credits';
import { payload, problem, reject, responseError } from './http';
import { chat } from './inference';
import { connect, disconnect, issue, revoke } from './manage';
import { managedCatalog } from './pool';
import { promotionalModels, promotionTrial } from './promotions';
import { sharedCatalog, sponsoredModel, type SponsoredModel } from './shared';
import { summary } from './store';
import type { GatewayEnv, GatewayPorts, Principal } from './types';
import { accessOptions, finishWeb, startWeb } from './web-login';

export type { GatewayEnv, GatewayPorts } from './types';

const chatPaths = [PATHS.chat, PATHS.messages, PATHS.responses];

function nativeModel(model: SponsoredModel, trial: boolean) {
  return {
    ...model,
    object: 'model',
    owned_by: PROVIDERS.GYBLOS,
    funding: trial ? FUNDING.WELCOME : FUNDING.FREE,
    created: 0,
  };
}

function listedModel(model: unknown) {
  if (!record(model) || typeof model.trial !== 'boolean') return;
  const { id, trial, prices } = model;
  if (typeof id !== 'string' || selectModel(id).provider !== PROVIDERS.GYBLOS)
    return;
  const entry = trial ? sponsoredModel(id, prices) : { id };
  return entry && nativeModel(entry, trial);
}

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
  if ('shared' in account) {
    const shared = await sharedCatalog(
      context.env,
      ports,
      context.req.raw.signal,
    );
    connected = shared.connected;
    for (const id of shared.ids) data.push(nativeModel({ id }, false));
    const active = await promotionalModels(
      context.env,
      account.id,
      shared.promotions,
      context.req.raw.signal,
    ).catch(() => []);
    for (const model of active) data.push(nativeModel(model, true));
  } else if ('secret' in account)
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
          const entry = listedModel(model);
          if (entry) data.push(entry);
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
    ...('managedOnly' in account && { buyer: false }),
    ...('shared' in account && { shared: true }),
  });
}
async function trial(context: Scope, ports: GatewayPorts, claim: boolean) {
  const user = await browser(context);
  const confirmation = claim ? await payload(context.req.raw) : undefined;
  if (claim && confirmation?.confirm !== true) return reject();
  if ('shared' in user.account)
    return promotionTrial(
      context.env,
      ports,
      user.account.id,
      confirmation,
      context.req.raw.signal,
    ).catch(responseError);
  if (!('secret' in user.account))
    return reject(ERRORS.DENIED, STATUS.FORBIDDEN);
  const response = await ports.bridge(
    user.account,
    claim ? COMMANDS.CLAIM : COMMANDS.TRIAL,
    {},
    context.req.raw.signal,
  );
  if (response.status === STATUS.AUTH)
    return problem(ERRORS.LOGIN, STATUS.DOWN);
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
    context.header('cache-control', 'no-store');
    context.header('x-content-type-options', 'nosniff');
    context.header('referrer-policy', 'no-referrer');
  });
  app.on('GET', [PATHS.health, PATHS.apiHealth], (context) =>
    context.json({ ok: true }),
  );
  app.get(PATHS.device, (context) => context.json(accessOptions(context.env)));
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
    context.json(await summary(context.env, await browser(context))),
  );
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
  app.on('POST', chatPaths, async (context) =>
    chat(context, await identify(context), ports),
  );
  app.notFound(() => problem(ERRORS.MISSING, STATUS.MISSING));
  app.onError((err, ctx) => clientFailure(ctx.req.path, responseError(err)));
  return app;
}
