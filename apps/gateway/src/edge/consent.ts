import { deleteCookie, getCookie, setCookie } from 'hono/cookie';

import {
  ACTION,
  EVENT,
  isReference,
  LIMIT,
  parseBatch,
} from '@gyblos/sdk-analytics';
import { allowed } from '@gyblos/worker/rate-limit';

import {
  CONSENT_HEADER,
  ERRORS,
  JSON_TYPE,
  LIMITS,
  PATHS,
  PRODUCT,
  STATUS,
  WORKSPACE_HEADER,
} from '../constants';
import { limitedText, parseJson } from '../contract';
import { browser, type Scope } from './auth';
import { choiceRevision, flowCookie } from './consent-reference';
import { payload, reject } from './http';
import { recordStart, saveLogin } from './login-attribution';
import { recordExit } from './login-exits';
import type { GatewayEnv, GatewayPorts, Principal } from './types';
import { withdraw } from './withdrawal';

const options = {
  httpOnly: true,
  secure: true,
  sameSite: 'Lax',
  path: '/',
} as const;
export function accounts(
  bindings: Pick<GatewayEnv, 'ANALYTICS_ACCOUNTS'>,
): string[] {
  const parsed = parseJson(bindings.ANALYTICS_ACCOUNTS ?? '');
  return Array.isArray(parsed) &&
    parsed.every(
      (id: unknown) => typeof id === 'string' && /^[1-9][0-9]*$/u.test(id),
    )
    ? parsed
    : [];
}
export function available(bindings: GatewayEnv) {
  return (
    bindings.PRODUCT_ANALYTICS === PRODUCT.enabled &&
    accounts(bindings).length > 0 &&
    !!bindings.ANALYTICS_LIMITER &&
    !!bindings.ANALYTICS_EVENTS &&
    !!bindings.ANALYTICS_FACTS
  );
}
export function offered(bindings: GatewayEnv) {
  return available(bindings) ||
    (bindings.ANALYTICS_FACTS && bindings.ANALYTICS_LIMITER)
    ? { analytics: true }
    : {};
}
export function eligible(bindings: GatewayEnv, id: string) {
  return accounts(bindings).includes(id);
}
function token(context: Scope) {
  const value = getCookie(context, PRODUCT.cookie);
  return isReference(value) ? value : null;
}
async function check(context: Scope, withdrawing = false) {
  const bindings = context.env;
  if (!available(bindings) && !(withdrawing && bindings.ANALYTICS_FACTS))
    return reject(ERRORS.MISSING, STATUS.MISSING);
  if (
    context.req.method === 'POST' &&
    !withdrawing &&
    context.req.header('sec-gpc') === '1'
  )
    return reject(ERRORS.DENIED, STATUS.FORBIDDEN);
  if (
    context.req.method === 'POST' &&
    (!bindings.ANALYTICS_LIMITER ||
      !(await allowed(
        bindings.ANALYTICS_LIMITER,
        context.req.header('cf-connecting-ip') ?? 'local',
      )))
  )
    return reject(ERRORS.RATE, STATUS.BUSY);
  if (!context.req.header(WORKSPACE_HEADER)) return undefined;
  const actor = await browser(context);
  if (!withdrawing && !eligible(bindings, actor.account.id))
    return reject(ERRORS.DENIED, STATUS.FORBIDDEN);
  return actor;
}
async function current(context: Scope, actor?: Principal) {
  const result = await context.env.DB.prepare(
    `SELECT
 (SELECT v.visit FROM product_visits v WHERE v.token=? AND v.started>? AND
 ((? IS NULL AND v.person IS NULL) OR v.person=(SELECT person FROM product_members WHERE owner=?))) visit,
 (SELECT person FROM product_members WHERE owner=?) member`,
  )
    .bind(
      token(context),
      Date.now() - PRODUCT.retention,
      actor?.owner ?? null,
      actor?.owner ?? null,
      actor?.owner ?? null,
    )
    .all();
  const member = result.results[0]?.member;
  return {
    visit: result.results[0]?.visit,
    member: typeof member === 'string' ? member : null,
  };
}
async function remove(context: Scope, revision: unknown, actor?: Principal) {
  await withdraw(context, token(context), revision, actor?.owner);
  deleteCookie(context, PRODUCT.cookie, options);
  return context.json({
    enabled: false,
    account: false,
    allowed: permitted(context, actor),
  });
}
async function enroll(
  context: Scope,
  now: number,
  actor: Principal | undefined,
  member: string | null,
) {
  const db = context.env.DB;
  const key = crypto.randomUUID();
  const visit = crypto.randomUUID();
  if (actor) {
    const fresh =
      'NOT EXISTS(SELECT 1 FROM product_withdrawals WHERE owner=? AND requested>=?)';
    const [, saved] = await db.batch([
      db
        .prepare(
          'INSERT OR IGNORE INTO product_members(owner,person,since) SELECT ?,?,? WHERE ? IS NULL AND ' +
            fresh,
        )
        .bind(actor.owner, crypto.randomUUID(), now, member, actor.owner, now),
      db
        .prepare(
          'INSERT INTO product_visits(token,visit,started,person) SELECT ?,?,?,person FROM product_members WHERE owner=? AND (? IS NULL OR person=?) AND ' +
            fresh,
        )
        .bind(key, visit, now, actor.owner, member, member, actor.owner, now),
    ]);
    if (!saved?.meta.changes) return reject(ERRORS.CONSENT, STATUS.CONFLICT);
  } else {
    await db
      .prepare('INSERT INTO product_visits(token,visit,started) VALUES(?,?,?)')
      .bind(key, visit, now)
      .run();
  }
  setCookie(context, PRODUCT.cookie, key, {
    ...options,
    maxAge: PRODUCT.retention / LIMITS.second,
  });
  return context.json({
    enabled: true,
    account: !!actor,
    allowed: true,
    revision: await choiceRevision(key),
  });
}
function permitted(context: Scope, actor?: Principal) {
  return (
    available(context.env) &&
    context.req.header('sec-gpc') !== '1' &&
    (!actor || eligible(context.env, actor.account.id))
  );
}
export async function consent(context: Scope) {
  const requested = Date.now();
  const input =
    context.req.method === 'POST' ? await payload(context.req.raw) : undefined;
  const signed = !!context.req.header(WORKSPACE_HEADER);
  const scoped =
    input?.enabled === signed && typeof input.revision === 'string';
  const optIn = signed && input?.enabled === true && input.account === true;
  if (
    input &&
    (typeof input.enabled !== 'boolean' ||
      Object.keys(input).length !== (scoped || optIn ? 2 : 1))
  )
    return reject();
  const actor = await check(context, !input || input.enabled === false);
  if (input?.enabled === false) return remove(context, input.revision, actor);
  const { visit, member } = await current(context, actor);
  const key = token(context);
  const selection = member
    ? await choiceRevision('member/' + member)
    : undefined;
  if (actor && input && !optIn && (!selection || selection !== input.revision))
    return reject(ERRORS.CONSENT, STATUS.CONFLICT);
  if (!input || visit)
    return context.json({
      enabled: !!visit,
      account: !!member,
      revision:
        visit && key
          ? await choiceRevision(key)
          : !visit
            ? selection
            : undefined,
      allowed: permitted(context, actor),
    });
  return enroll(context, requested, actor, scoped ? member : null);
}
export async function collect(context: Scope) {
  const actor = await check(context);
  const { visit } = await current(context, actor);
  if (!isReference(visit)) return reject(ERRORS.DENIED, STATUS.FORBIDDEN);
  const key = token(context);
  if (
    !key ||
    context.req.header(CONSENT_HEADER) !== (await choiceRevision(key))
  )
    return reject(ERRORS.CONSENT, STATUS.CONFLICT);
  if (
    context.req.header('content-type')?.split(';')[0]?.toLowerCase() !==
    JSON_TYPE
  )
    return reject(ERRORS.BAD, STATUS.UNSUPPORTED);
  const body = await limitedText(context.req.raw, LIMIT.bytes);
  const events = parseBatch(body, Date.now());
  if (
    !events ||
    (!actor &&
      events.some(
        (item) =>
          item.name !== EVENT.LOGIN &&
          item.name !== EVENT.ARRIVAL &&
          !(
            item.name === EVENT.ACTION &&
            item.properties.surface === ACTION.VISIT
          ),
      ))
  )
    return reject();
  const sent = await context.env.ANALYTICS_EVENTS?.submit(
    body,
    context.req.header('origin') ?? '',
    true,
    visit,
  );
  if (!sent) return reject(ERRORS.UNAVAILABLE, STATUS.DOWN);
  return context.json({ ok: true });
}

function trackAuth(context: Scope, waitUntil: GatewayPorts['waitUntil']) {
  const path = context.req.path;
  const start =
    (path === PATHS.device || path === PATHS.github) &&
    context.req.method === 'POST' &&
    context.res.ok;
  const login = context.get('login');
  if (!start && !login) return;
  const key = token(context);
  const cookie = flowCookie(context);
  const attempt = context.get('attempt');
  const now = Date.now();
  const previous = getCookie(context, cookie);
  const revision = context.req.header(CONSENT_HEADER);
  if (start && waitUntil && key && revision && attempt) {
    const flow = crypto.randomUUID();
    setCookie(context, cookie, flow, {
      ...options,
      maxAge: LIMITS.deviceExpires,
    });
    const db = context.env.DB;
    waitUntil(
      attempt(flow)
        .then((id) => recordStart(db, key, revision, id, now))
        .catch(() => undefined),
    );
    return;
  }
  if (start || previous) deleteCookie(context, cookie, options);
  if (waitUntil && login && eligible(context.env, login.account)) {
    const flow =
      attempt && isReference(previous)
        ? attempt(previous)
        : Promise.resolve('');
    const db = context.env.DB;
    waitUntil(
      flow
        .then((id) => saveLogin(db, login, key ?? '', id, now))
        .catch(() => undefined),
    );
  }
}
export function afterLogin(context: Scope, ports: GatewayPorts) {
  try {
    if (
      context.req.path === PATHS.signout &&
      context.req.method === 'POST' &&
      context.res.ok
    ) {
      for (const name of [PRODUCT.cookie, PRODUCT.web, PRODUCT.device]) {
        if (getCookie(context, name)) deleteCookie(context, name, options);
      }
      return;
    }
    if (!context.req.path.startsWith('/api/')) return;
    const schedule =
      ports.waitUntil &&
      available(context.env) &&
      context.req.header('sec-gpc') !== '1'
        ? ports.waitUntil
        : undefined;
    if (
      schedule &&
      (context.req.path === PATHS.githubCallback ||
        context.req.path === PATHS.login)
    )
      recordExit(context, token(context), schedule);
    trackAuth(context, schedule);
  } catch {
    return;
  }
}
