import { EVENT } from '@gyblos/sdk-analytics';

import { PRODUCT } from '../constants';
import type { VerifiedLogin } from './auth';
import { choiceRevision } from './consent-reference';
import type { GatewayEnv } from './types';
import { discardWithdrawnChoice } from './withdrawal';

export async function recordStart(
  db: GatewayEnv['DB'],
  key: string,
  revision: string,
  flow: string,
  now: number,
) {
  if (revision !== (await choiceRevision(key))) return;
  await db
    .prepare(
      'INSERT INTO product_logins(id,visit,started) SELECT ?,visit,? FROM product_visits WHERE token=? AND person IS NULL AND started>? AND started<=?',
    )
    .bind(flow, now, key, now - PRODUCT.retention, now)
    .run();
}

export function saveLogin(
  db: GatewayEnv['DB'],
  login: VerifiedLogin,
  key: string,
  flow: string,
  now: number,
) {
  const { owner, created, registered, session } = login;
  const chosen = `v.token=? AND v.person IS NULL AND v.started>? AND v.visit=(
 SELECT visit FROM product_logins WHERE id=? AND completed IS NULL AND started>? AND started>=v.started AND started<=?)`;
  const attempt = [
    key,
    now - PRODUCT.retention,
    flow,
    now - PRODUCT.flow,
    created,
  ];
  return db.batch([
    ...discardWithdrawnChoice(db, owner, key, flow, now),
    db
      .prepare(
        `INSERT OR IGNORE INTO product_members(owner,person,since)
 SELECT u.id,?,CASE WHEN ? THEN u.created_at ELSE ? END FROM user u,product_visits v
 WHERE u.id=? AND ${chosen}`,
      )
      .bind(
        crypto.randomUUID(),
        Number(registered),
        created,
        owner,
        ...attempt,
      ),
    db
      .prepare(
        `INSERT OR IGNORE INTO product_deliveries(person,name,source,operation,occurred)
 SELECT m.person,?,v.visit,v.visit,? FROM product_members m,product_visits v
 WHERE m.owner=? AND m.since<=? AND ${chosen}`,
      )
      .bind(EVENT.VISIT, created, owner, created, ...attempt),
    db
      .prepare(
        'UPDATE product_visits AS v SET person=(SELECT person FROM product_members WHERE owner=?) WHERE ' +
          chosen,
      )
      .bind(owner, ...attempt),
    db
      .prepare(
        `UPDATE product_logins SET completed=?,registered=? WHERE id=? AND completed IS NULL AND started>? AND started<=?
 AND visit IN (SELECT v.visit FROM product_visits v JOIN product_members m ON m.person=v.person WHERE v.token=? AND m.owner=? AND v.started<=product_logins.started)`,
      )
      .bind(
        created,
        Number(registered),
        flow,
        now - PRODUCT.flow,
        created,
        key,
        owner,
      ),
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
