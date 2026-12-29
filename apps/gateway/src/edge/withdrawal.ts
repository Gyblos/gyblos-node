import { ERRORS, PRODUCT, STATUS } from '../constants';
import { auth, type Scope } from './auth';
import { reject } from './http';
import type { GatewayEnv } from './types';

export async function choiceRevision(token: string) {
  const bytes = new TextEncoder().encode('gyblos/consent/v1/' + token);
  const digest = await crypto.subtle.digest('SHA-256', bytes);
  return btoa(String.fromCharCode(...new Uint8Array(digest)));
}

async function eraseAccount(
  db: GatewayEnv['DB'],
  owner: string,
  key: string | null,
  participant: string | null,
) {
  const now = Date.now();
  const member = 'owner=? AND (? IS NULL OR person=?)';
  const visits =
    '(person IN (SELECT person FROM product_members WHERE ' +
    member +
    ') OR (token=? AND person IS NULL))';
  const scope = [owner, participant, participant];
  const [marked] = await db.batch([
    db
      .prepare(
        `INSERT INTO product_withdrawals(owner,requested)
 SELECT ?,? WHERE ? IS NULL OR EXISTS(SELECT 1 FROM product_members WHERE owner=? AND person=?)
 ON CONFLICT(owner) DO UPDATE SET requested=max(requested,excluded.requested)`,
      )
      .bind(owner, now, participant, owner, participant),
    db
      .prepare(
        'INSERT OR IGNORE INTO product_removals SELECT visit,? FROM product_visits WHERE ' +
          visits,
      )
      .bind(now, ...scope, key),
    db
      .prepare(
        'INSERT OR IGNORE INTO product_removals SELECT person,? FROM product_members WHERE ' +
          member,
      )
      .bind(now, ...scope),
    db
      .prepare('DELETE FROM product_visits WHERE ' + visits)
      .bind(...scope, key),
    db.prepare('DELETE FROM product_members WHERE ' + member).bind(...scope),
  ]);
  if (!marked?.meta.changes) reject(ERRORS.CONSENT, STATUS.CONFLICT);
}

export async function withdraw(
  context: Scope,
  key: string | null,
  revision: unknown,
  owner?: string,
) {
  const db = context.env.DB;
  if (owner) return eraseAccount(db, owner, key, null);
  if (!key || revision !== (await choiceRevision(key)))
    return reject(ERRORS.CONSENT, STATUS.CONFLICT);
  const now = Date.now();
  const [, removed, linked] = await db.batch([
    db
      .prepare(
        'INSERT OR IGNORE INTO product_removals SELECT visit,? FROM product_visits WHERE token=? AND person IS NULL',
      )
      .bind(now, key),
    db
      .prepare('DELETE FROM product_visits WHERE token=? AND person IS NULL')
      .bind(key),
    db
      .prepare(
        'SELECT m.owner,m.person FROM product_visits v JOIN product_members m ON m.person=v.person WHERE v.token=? AND v.started>?',
      )
      .bind(key, now - PRODUCT.retention),
  ]);
  if (removed?.meta.changes) return;
  const member = linked?.results?.[0];
  if (!member || typeof member.person !== 'string')
    return reject(ERRORS.CONSENT, STATUS.CONFLICT);
  const session = await auth(context.env).api.getSession({
    headers: context.req.raw.headers,
  });
  if (!session || session.user.id !== member.owner)
    return reject(ERRORS.AUTH, STATUS.AUTH);
  return eraseAccount(db, session.user.id, null, member.person);
}

export function discardWithdrawnChoice(
  db: GatewayEnv['DB'],
  owner: string,
  key: string,
  flow: string,
  now: number,
) {
  const stale =
    'token=? AND person IS NULL AND visit=(SELECT visit FROM product_logins WHERE id=? AND completed IS NULL) AND started<=(SELECT requested FROM product_withdrawals WHERE owner=?)';
  return [
    db
      .prepare(
        'INSERT OR IGNORE INTO product_removals SELECT visit,? FROM product_visits WHERE ' +
          stale,
      )
      .bind(now, key, flow, owner),
    db
      .prepare('DELETE FROM product_visits WHERE ' + stale)
      .bind(key, flow, owner),
  ];
}
