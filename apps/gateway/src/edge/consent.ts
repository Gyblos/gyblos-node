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
  ERRORS,
  JSON_TYPE,
  LIMITS,
  PATHS,
  PRODUCT,
  STATUS,
  WORKSPACE_HEADER,
} from '../constants';
import { limitedText, parseJson } from '../contract';
import { auth, browser, type Scope, type VerifiedLogin } from './auth';
import { payload, reject } from './http';
import { recordExit } from './login-exits';
import type { GatewayEnv, GatewayPorts, Principal } from './types';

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
 EXISTS(SELECT 1 FROM product_members WHERE owner=?) account`,
  )
    .bind(
      token(context),
      Date.now() - PRODUCT.retention,
      actor?.owner ?? null,
      actor?.owner ?? null,
      actor?.owner ?? null,
    )
    .all();
  return {
    visit: result.results[0]?.visit,
    account: result.results[0]?.account === 1,
  };
}
function revoke(
  db: GatewayEnv['DB'],
  owner: string | null,
  key: string | null,
) {
  const now = Date.now();
  const visits =
    '(person IN (SELECT person FROM product_members WHERE owner=?) OR (token=? AND person IS NULL))';
  return db.batch([
    db
      .prepare(
        'INSERT OR IGNORE INTO product_removals SELECT visit,? FROM product_visits WHERE ' +
          visits,
      )
      .bind(now, owner, key),
    db
      .prepare(
        'INSERT OR IGNORE INTO product_removals SELECT person,? FROM product_members WHERE owner=?',
      )
      .bind(now, owner),
    db.prepare('DELETE FROM product_visits WHERE ' + visits).bind(owner, key),
    db.prepare('DELETE FROM product_members WHERE owner=?').bind(owner),
    db
      .prepare(
        'SELECT m.owner FROM product_visits v JOIN product_members m ON m.person=v.person WHERE v.token=?',
      )
      .bind(key),
  ]);
}
async function remove(context: Scope, actor?: Principal) {
  const db = context.env.DB;
  const key = token(context);
  const result = await revoke(db, actor?.owner ?? null, key);
  const linked = result.at(-1)?.results?.[0]?.owner;
  if (!actor && linked !== undefined) {
    const session = await auth(context.env).api.getSession({
      headers: context.req.raw.headers,
    });
    if (!session || session.user.id !== linked)
      return reject(ERRORS.AUTH, STATUS.AUTH);
    await revoke(db, session.user.id, key);
  }
  deleteCookie(context, PRODUCT.cookie, options);
  return context.json({
    enabled: false,
    account: false,
    allowed: permitted(context, actor),
  });
}
async function enroll(context: Scope, actor?: Principal) {
  const db = context.env.DB;
  const now = Date.now();
  const key = crypto.randomUUID();
  const visit = crypto.randomUUID();
  if (actor) {
    await db.batch([
      db
        .prepare(
          'INSERT OR IGNORE INTO product_members(owner,person,since) VALUES(?,?,?)',
        )
        .bind(actor.owner, crypto.randomUUID(), now),
      db
        .prepare(
          'INSERT INTO product_visits(token,visit,started,person) SELECT ?,?,?,person FROM product_members WHERE owner=?',
        )
        .bind(key, visit, now, actor.owner),
    ]);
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
  return context.json({ enabled: true, account: !!actor, allowed: true });
}
function permitted(context: Scope, actor?: Principal) {
  return (
    available(context.env) &&
    context.req.header('sec-gpc') !== '1' &&
    (!actor || eligible(context.env, actor.account.id))
  );
}
export async function consent(context: Scope) {
  const input =
    context.req.method === 'POST' ? await payload(context.req.raw) : undefined;
  if (
    input &&
    (Object.keys(input).length !== 1 || typeof input.enabled !== 'boolean')
  )
    return reject();
  const actor = await check(context, !input || input.enabled === false);
  if (input?.enabled === false) return remove(context, actor);
  const state = await current(context, actor);
  if (!input || state.visit)
    return context.json({
      enabled: !!state.visit,
      account: state.account,
      allowed: permitted(context, actor),
    });
  return enroll(context, actor);
}
export async function collect(context: Scope) {
  const actor = await check(context);
  const { visit } = await current(context, actor);
  if (!isReference(visit)) return reject(ERRORS.DENIED, STATUS.FORBIDDEN);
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

function saveLogin(
  bindings: GatewayEnv,
  login: VerifiedLogin,
  key: string,
  flow: string,
  now: number,
) {
  const db = bindings.DB;
  const { owner, created, registered, session } = login;
  return db.batch([
    db
      .prepare(
        `INSERT OR IGNORE INTO product_members(owner,person,since)
 SELECT u.id,?,CASE WHEN ? THEN u.created_at ELSE ? END FROM user u,product_visits v
 WHERE u.id=? AND v.token=? AND v.person IS NULL AND v.started>? AND v.started<=?`,
      )
      .bind(
        crypto.randomUUID(),
        Number(registered),
        created,
        owner,
        key,
        now - PRODUCT.retention,
        created,
      ),
    db
      .prepare(
        `INSERT OR IGNORE INTO product_deliveries(person,name,source,operation,occurred)
 SELECT m.person,?,v.visit,v.visit,? FROM product_members m,product_visits v
 WHERE m.owner=? AND m.since<=? AND v.token=? AND v.person IS NULL AND v.started>? AND v.started<=?`,
      )
      .bind(
        EVENT.VISIT,
        created,
        owner,
        created,
        key,
        now - PRODUCT.retention,
        created,
      ),
    db
      .prepare(
        'UPDATE product_visits SET person=(SELECT person FROM product_members WHERE owner=?) WHERE token=? AND person IS NULL AND started>?',
      )
      .bind(owner, key, now - PRODUCT.retention),
    db
      .prepare(
        `UPDATE product_logins SET completed=?,registered=? WHERE id=? AND completed IS NULL AND started>?
 AND visit IN (SELECT v.visit FROM product_visits v JOIN product_members m ON m.person=v.person WHERE v.token=? AND m.owner=?)`,
      )
      .bind(created, Number(registered), flow, now - PRODUCT.flow, key, owner),
    db
      .prepare(
        'INSERT OR IGNORE INTO product_deliveries(person,name,source,operation,occurred) SELECT person,?,?,?,? FROM product_members WHERE owner=? AND since<=?',
      )
      .bind(
        EVENT.SESSION,
        session,
        crypto.randomUUID(),
        created,
        owner,
        created,
      ),
  ]);
}
function trackAuth(
  context: Scope,
  waitUntil: NonNullable<GatewayPorts['waitUntil']>,
) {
  const path = context.req.path;
  const start =
    (path === PATHS.device || path === PATHS.github) &&
    context.req.method === 'POST' &&
    context.res.ok;
  const login = context.get('login');
  if (!start && !login) return;
  const key = token(context);
  const cookie =
    path === PATHS.github || path === PATHS.githubCallback
      ? PRODUCT.web
      : PRODUCT.device;
  const now = Date.now();
  if (start && key) {
    const flow = crypto.randomUUID();
    setCookie(context, cookie, flow, {
      ...options,
      maxAge: LIMITS.deviceExpires,
    });
    const db = context.env.DB;
    waitUntil(
      Promise.resolve()
        .then(() =>
          db
            .prepare(
              'INSERT INTO product_logins(id,visit,started) SELECT ?,visit,? FROM product_visits WHERE token=? AND person IS NULL AND started>?',
            )
            .bind(flow, now, key, now - PRODUCT.retention)
            .run(),
        )
        .catch(() => undefined),
    );
  }
  if (login && eligible(context.env, login.account)) {
    const flow = getCookie(context, cookie) ?? '';
    if (flow) deleteCookie(context, cookie, options);
    const bindings = context.env;
    waitUntil(
      Promise.resolve()
        .then(() => saveLogin(bindings, login, key ?? '', flow, now))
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
    if (
      !ports.waitUntil ||
      !context.req.path.startsWith('/api/') ||
      !available(context.env) ||
      context.req.header('sec-gpc') === '1'
    )
      return;
    if (
      context.req.path === PATHS.githubCallback ||
      context.req.path === PATHS.login
    )
      recordExit(context, token(context), ports.waitUntil);
    trackAuth(context, ports.waitUntil);
  } catch {
    return;
  }
}
