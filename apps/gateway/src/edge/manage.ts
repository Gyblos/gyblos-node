import { CREDITS, ERRORS, LIMITS, STATUS } from '../constants';
import { isExternal, selectModel } from '../contract';
import { auth, type Scope } from './auth';
import { payload, reject } from './http';
import { sealSecret } from './providers';
import type { Principal } from './types';

export async function issue(context: Scope, user: Principal) {
  const data = await payload(context.req.raw);
  const name = typeof data.name === 'string' ? data.name.trim() : '';
  const { limit, external, managed = false } = data;
  if (
    !name ||
    name.length > LIMITS.name ||
    /[\p{Cc}\p{Cf}]/u.test(name) ||
    typeof limit !== 'number' ||
    !Number.isSafeInteger(limit) ||
    limit < 1 ||
    limit > LIMITS.accountDaily ||
    typeof external !== 'boolean' ||
    typeof managed !== 'boolean' ||
    (managed && context.env.CREDITS_ENABLED !== CREDITS.enabled)
  )
    return reject();
  const db = context.env.DB;
  const key = await auth(context.env).api.createApiKey({
    body: { userId: user.owner, name },
  });
  const saved = await db
    .prepare(
      'INSERT INTO key_policy (id,daily,external,managed,tail) SELECT ?,?,?,?,? WHERE (SELECT count(*) FROM key_policy p JOIN apikey k ON k.id=p.id WHERE k.reference_id=? AND p.revoked IS NULL)<?',
    )
    .bind(
      key.id,
      limit,
      Number(external),
      Number(managed),
      key.key.slice(-LIMITS.preview),
      user.owner,
      LIMITS.keys,
    )
    .run();
  if (!saved.meta.changes) {
    await db
      .prepare('DELETE FROM apikey WHERE id=? AND reference_id=?')
      .bind(key.id, user.owner)
      .run();
    return reject(ERRORS.RATE, STATUS.BUSY);
  }
  return context.json({ id: key.id, secret: key.key }, STATUS.CREATED);
}
export async function revoke(context: Scope, user: Principal) {
  const { id } = await payload(context.req.raw);
  if (typeof id !== 'string') return reject();
  const { DB } = context.env;
  const results = await DB.batch([
    DB.prepare(
      'UPDATE key_policy SET revoked=? WHERE id=? AND revoked IS NULL AND EXISTS (SELECT 1 FROM apikey WHERE id=? AND reference_id=?)',
    ).bind(Date.now(), id, id, user.owner),
    DB.prepare(
      'UPDATE apikey SET enabled=0 WHERE id=? AND reference_id=?',
    ).bind(id, user.owner),
  ]);
  if (!results[0]?.meta.changes) return reject(ERRORS.MISSING, STATUS.MISSING);
  return context.json({ ok: true });
}
export async function connect(context: Scope, user: Principal) {
  const { provider, secret, model } = await payload(context.req.raw);
  if (
    !isExternal(provider) ||
    typeof secret !== 'string' ||
    secret.length < LIMITS.connectionKeyMin ||
    secret.length > LIMITS.connectionKeyMax ||
    !/^[!-~]+$/.test(secret) ||
    typeof model !== 'string'
  )
    return reject();
  const route = selectModel(provider + '/' + model);
  if (route.provider !== provider) return reject();
  const sealed = await sealSecret(
    context.env.BYOK_MASTER,
    user.owner,
    provider,
    secret,
  );
  await context.env.DB.prepare(
    'INSERT INTO connections (owner,provider,model,secret,tail,updated) VALUES (?,?,?,?,?,?) ON CONFLICT(owner,provider) DO UPDATE SET model=excluded.model,secret=excluded.secret,tail=excluded.tail,updated=excluded.updated',
  )
    .bind(
      user.owner,
      provider,
      route.model,
      sealed,
      secret.slice(-LIMITS.preview),
      Date.now(),
    )
    .run();
  return context.json({ ok: true });
}
export async function disconnect(context: Scope, user: Principal) {
  const { provider } = await payload(context.req.raw);
  if (!isExternal(provider)) return reject();
  const reply = await context.env.DB.prepare(
    'DELETE FROM connections WHERE owner=? AND provider=?',
  )
    .bind(user.owner, provider)
    .run();
  if (!reply.meta.changes) return reject(ERRORS.MISSING, STATUS.MISSING);
  return context.json({ ok: true });
}
