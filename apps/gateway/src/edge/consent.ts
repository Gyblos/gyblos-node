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
import { browser, type Scope, type VerifiedLogin } from './auth';
import { payload, reject } from './http';
import { recordExit } from './login-exits';
import type { GatewayEnv, GatewayPorts, Principal } from './types';
import { choiceRevision, discardWithdrawnChoice, withdraw } from './withdrawal';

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
async function remove(context: Scope, revision: unknown, actor?: Principal) {
  await withdraw(context, token(context), revision, actor?.owner);
  deleteCookie(context, PRODUCT.cookie, options);
  return context.json({
    enabled: false,
    account: false,
    allowed: permitted(context, actor),
  });
}
async function enroll(context: Scope, now: number, actor?: Principal) {
  const db = context.env.DB;
  const key = crypto.randomUUID();
  const visit = crypto.randomUUID();
  if (actor) {
    const fresh =
      'NOT EXISTS(SELECT 1 FROM product_withdrawals WHERE owner=? AND requested>=?)';
    const [, saved] = await db.batch([
      db
        .prepare(
          'INSERT OR IGNORE INTO product_members(owner,person,since) SELECT ?,?,? WHERE ' +
            fresh,
        )
        .bind(actor.owner, crypto.randomUUID(), now, actor.owner, now),
      db
        .prepare(
          'INSERT INTO product_visits(token,visit,started,person) SELECT ?,?,?,person FROM product_members WHERE owner=? AND ' +
            fresh,
        )
        .bind(key, visit, now, actor.owner, actor.owner, now),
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
    ...(!actor && { revision: await choiceRevision(key) }),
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
  const scopedToVisit =
    input?.enabled === false &&
    !context.req.header(WORKSPACE_HEADER) &&
    typeof input.revision === 'string';
  if (
    input &&
    (typeof input.enabled !== 'boolean' ||
      Object.keys(input).length !== (scopedToVisit ? 2 : 1))
  )
    return reject();
  const actor = await check(context, !input || input.enabled === false);
  if (input?.enabled === false) return remove(context, input.revision, actor);
  const state = await current(context, actor);
  const key = token(context);
  if (!input || state.visit)
    return context.json({
      enabled: !!state.visit,
      account: state.account,
      ...(!actor && state.visit && key
        ? { revision: await choiceRevision(key) }
        : {}),
      allowed: permitted(context, actor),
    });
  return enroll(context, requested, actor);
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
    ...discardWithdrawnChoice(db, owner, key, now),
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
