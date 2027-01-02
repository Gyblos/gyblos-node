import { createHmac } from 'node:crypto';

import { apiKey } from '@better-auth/api-key';
import { drizzleAdapter } from 'better-auth/adapters/drizzle';
import { createAuthEndpoint } from 'better-auth/api';
import { setSessionCookie } from 'better-auth/cookies';
import { betterAuth } from 'better-auth/minimal';
import type { Context } from 'hono';
import { deleteCookie, getCookie, setCookie } from 'hono/cookie';

import { createD1Orm } from '@gyblos/worker/d1';

import {
  COMMANDS,
  DEVICE_COOKIE,
  DEVICE_URL,
  ERRORS,
  LIMITS,
  MESSAGES_KEY,
  PATHS,
  PLAYGROUND,
  STATUS,
  TOKEN_PREFIX,
  WORKSPACE_HEADER,
} from '../constants';
import {
  limitedText,
  parseAccounts,
  parseJson,
  record,
  type Member,
} from '../contract';
import { bindAttempt } from './consent-reference';
import { githubEndpoints } from './github';
import { payload, reject } from './http';
import * as schema from './schema';
import { accountName, currentMember } from './shared';
import type { GatewayEnv, GatewayPorts, Principal } from './types';

function buyerSession(verified?: Member, source?: Scope) {
  return createAuthEndpoint('/device', { method: 'POST' }, async (ctx) => {
    if (!verified) return reject(ERRORS.AUTH, STATUS.AUTH);
    const name = accountName(verified);
    const email = 'github-' + name + '@accounts.invalid';
    const adapter = ctx.context.internalAdapter;
    const existing = await adapter.findUserByEmail(email);
    const user =
      existing?.user ??
      (await adapter
        .createUser(
          { name, email, emailVerified: false },
          {
            method: 'secret' in verified ? 'github-device' : 'github-web',
          },
        )
        .catch(async (error: unknown) => {
          const concurrent = await adapter.findUserByEmail(email);
          if (!concurrent) throw error;
          return concurrent.user;
        }));
    if (user.name !== name) return reject(ERRORS.DENIED, STATUS.FORBIDDEN);
    const session = await adapter.createSession(user.id);
    await setSessionCookie(ctx, { session, user });
    if (session.createdAt instanceof Date)
      source?.set('login', {
        owner: user.id,
        account: verified.id,
        session: session.id,
        created: session.createdAt.getTime(),
        registered: !existing,
      });
    return ctx.json({ ok: true });
  });
}
export function auth(
  bindings: GatewayEnv,
  verified?: Member,
  ports?: GatewayPorts,
  source?: Scope,
) {
  const orm = createD1Orm(bindings.DB, schema, 'gateway');
  return betterAuth({
    secret: bindings.AUTH_SECRET,
    baseURL: bindings.ORIGIN,
    basePath: PATHS.auth,
    database: drizzleAdapter(orm, {
      provider: 'sqlite',
      schema,
      transaction: false,
    }),
    logger: { disabled: true },
    telemetry: { enabled: false },
    advanced: {
      useSecureCookies: true,
      ipAddress: { disableIpTracking: true },
      defaultCookieAttributes: {
        sameSite: 'lax',
        httpOnly: true,
        secure: true,
      },
    },
    session: { expiresIn: LIMITS.session, disableSessionRefresh: true },
    plugins: [
      apiKey({
        defaultPrefix: LIMITS.prefix,
        requireName: true,
        rateLimit: { enabled: false },
      }),
      {
        id: 'gyblos-buyer',
        endpoints: {
          ...githubEndpoints(
            bindings,
            ports,
            source && ((state) => bindAttempt(source, state)),
          ),
          buyerSession: buyerSession(verified, source),
        },
      },
    ],
  });
}
export interface VerifiedLogin {
  owner: string;
  account: string;
  session: string;
  created: number;
  registered: boolean;
}
export type GatewayContext = {
  Bindings: GatewayEnv;
  Variables: {
    login?: VerifiedLogin;
    attempt?: (reference: string) => Promise<string>;
  };
};
export type Scope = Context<GatewayContext>;
const cookie = {
  secure: true,
  httpOnly: true,
  sameSite: 'Strict',
  path: PATHS.auth,
} as const;
export async function begin(context: Scope, ports: GatewayPorts) {
  const { login } = await payload(context.req.raw);
  const list = parseAccounts(context.env.ACCOUNTS);
  const account =
    login === undefined && list.length === 1
      ? list[0]
      : list.find(
          (member) =>
            typeof login === 'string' &&
            member.login === login.trim().toLowerCase(),
        );
  if (!account) return reject(ERRORS.DENIED, STATUS.FORBIDDEN);
  const challenge = crypto.randomUUID();
  const reply = await ports.bridge(
    account,
    COMMANDS.START,
    { challenge },
    context.req.raw.signal,
  );
  if (reply.status === STATUS.BUSY) return reject(ERRORS.RATE, STATUS.BUSY);
  if (!reply.ok) return reject(ERRORS.UNAVAILABLE, STATUS.DOWN);
  const data = parseJson(await limitedText(reply, LIMITS.console));
  if (
    !record(data) ||
    typeof data.userCode !== 'string' ||
    !/^([A-Z0-9]{4}-?[A-Z0-9]{4})$/.test(data.userCode) ||
    typeof data.expiresIn !== 'number' ||
    !Number.isSafeInteger(data.expiresIn) ||
    data.expiresIn <= 0
  )
    return reject(ERRORS.UNAVAILABLE, STATUS.DOWN);
  const expiresIn = Math.min(data.expiresIn, LIMITS.deviceExpires);
  bindAttempt(context, challenge);
  setCookie(context, DEVICE_COOKIE, account.login + '.' + challenge, {
    ...cookie,
    maxAge: expiresIn,
  });
  return context.json({ userCode: data.userCode, url: DEVICE_URL, expiresIn });
}
export async function complete(context: Scope, ports: GatewayPorts) {
  const parts = getCookie(context, DEVICE_COOKIE)?.split('.');
  const account = parseAccounts(context.env.ACCOUNTS).find(
    (member) => member.login === parts?.[0],
  );
  if (
    !account ||
    parts?.length !== 2 ||
    !parts[1] ||
    !/^[0-9a-f-]{36}$/.test(parts[1])
  )
    return reject(ERRORS.EXPIRED, STATUS.AUTH);
  bindAttempt(context, parts[1]);
  const cancel = (await payload(context.req.raw)).cancel === true;
  const reply = await ports.bridge(
    account,
    COMMANDS.POLL,
    { challenge: parts[1], cancel },
    context.req.raw.signal,
  );
  if (cancel) {
    deleteCookie(context, DEVICE_COOKIE, cookie);
    return context.json({ ok: true });
  }
  if (reply.status >= STATUS.SERVER)
    return reject(ERRORS.UNAVAILABLE, STATUS.DOWN);
  if (reply.status === STATUS.ACCEPTED)
    return context.json({ pending: true }, STATUS.ACCEPTED);
  if (!reply.ok) return reject(ERRORS.EXPIRED, STATUS.AUTH);
  const data = parseJson(await limitedText(reply, LIMITS.console));
  if (!record(data) || data.accountId !== account.id)
    return reject(ERRORS.DENIED, STATUS.FORBIDDEN);
  const response = await auth(
    context.env,
    account,
    undefined,
    context,
  ).api.buyerSession({
    headers: new Headers({ origin: context.env.ORIGIN }),
    asResponse: true,
  });
  deleteCookie(context, DEVICE_COOKIE, cookie);
  return response;
}
export function buyerPorts(
  ports: GatewayPorts,
  actor: Principal,
): GatewayPorts {
  return {
    ...ports,
    bridge(account, command, body, signal) {
      if (command !== COMMANDS.CHAT)
        return ports.bridge(account, command, body, signal);
      const scope = createHmac('sha256', account.secret)
        .update(
          JSON.stringify([
            'gyblos/buyer-mask/1',
            account.id,
            actor.owner,
            actor.keyId,
          ]),
        )
        .digest('hex');
      return ports.bridge(account, command, body, signal, scope);
    },
  };
}

export async function browser(context: Scope): Promise<Principal> {
  const session = await auth(context.env).api.getSession({
    headers: context.req.raw.headers,
  });
  const account = await currentMember(context.env, session?.user.name);
  if (
    !session ||
    !account ||
    (context.req.path !== PATHS.summary &&
      context.req.header(WORKSPACE_HEADER) !== accountName(account))
  )
    return reject(ERRORS.AUTH, STATUS.AUTH);
  return {
    owner: session.user.id,
    keyId: PLAYGROUND,
    daily: LIMITS.accountDaily,
    external: true,
    managed: true,
    account,
  };
}
export async function identify(context: Scope): Promise<Principal> {
  const authorization = context.req.header('authorization');
  const alternate =
    context.req.path === PATHS.messages
      ? context.req.header(MESSAGES_KEY)
      : undefined;
  const line = authorization ?? TOKEN_PREFIX + (alternate ?? '');
  if (
    (alternate !== undefined && line !== TOKEN_PREFIX + alternate) ||
    !line.startsWith(TOKEN_PREFIX + LIMITS.prefix) ||
    line.length > LIMITS.connectionKeyMax
  )
    return reject(ERRORS.KEY, STATUS.AUTH);
  const { valid, key } = await auth(context.env).api.verifyApiKey({
    body: { key: line.slice(TOKEN_PREFIX.length) },
  });
  if (!valid || !key) return reject(ERRORS.KEY, STATUS.AUTH);
  const { results } = await context.env.DB.prepare(
    'SELECT u.id AS owner, k.id AS keyId, u.name, p.daily, p.external, p.managed FROM key_policy p JOIN apikey k ON k.id=p.id JOIN user u ON k.reference_id=u.id WHERE p.id=? AND u.id=? AND k.enabled=1 AND p.revoked IS NULL',
  )
    .bind(key.id, key.referenceId)
    .all();
  const policy = results[0];
  const account = await currentMember(context.env, policy?.name);
  if (
    !account ||
    !policy ||
    policy.owner !== key.referenceId ||
    policy.keyId !== key.id ||
    typeof policy.daily !== 'number'
  )
    return reject(ERRORS.KEY, STATUS.AUTH);
  return {
    owner: policy.owner,
    keyId: policy.keyId,
    external: policy.external === 1,
    managed: policy.managed === 1,
    daily: policy.daily,
    account,
  };
}
