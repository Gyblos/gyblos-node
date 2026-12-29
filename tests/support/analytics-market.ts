import type { TestContext } from 'node:test';

import { gatewayTotals } from '@gyblos/gateway/operator';

import { createSqliteCreditsD1 } from './free-credits-d1';

export const day = 86_400_000;
export const hour = 3_600_000;
export const week = 7 * day;
const today = Math.floor(Date.now() / day);
export const monday = (today - ((today + 3) % 7)) * day;
export const seller = 'a'.repeat(64);
export const config = {
  ANALYTICS_ACCOUNTS: JSON.stringify(
    Array.from({ length: 200 }, (_, i) => String(i + 1)),
  ),
  ANALYTICS_MODELS:
    '["managed/first","managed/absent","openai/mini","gyblos/free"]',
  ANALYTICS_SUPPLY: JSON.stringify([
    { seller, label: 'seller-01', provider: 'provider-22', buyer: 'buyer-16' },
  ]),
  MANAGED_BUYERS: JSON.stringify([{ seller, capacity: 2 }]),
  PRODUCT_ANALYTICS: '1',
  INFERENCE_METRICS: '1',
};
export function market(t: TestContext) {
  const db = createSqliteCreditsD1(
    new URL('../../apps/gateway/migrations/', import.meta.url),
  );
  t.after(() => db.raw.close());
  const sql = db.raw;
  function member(number: number, at: number, joined = at) {
    const id = 'account-' + number;
    sql
      .prepare('INSERT INTO user VALUES(?,?,?,1,NULL,?,?)')
      .run(id, String(number), id, at, at);
    sql
      .prepare('INSERT INTO product_members VALUES(?,?,?)')
      .run(id, crypto.randomUUID(), joined);
    return id;
  }
  function key(id: string, at: number) {
    sql
      .prepare(
        "INSERT INTO apikey(id,config_id,reference_id,key,created_at,updated_at,enabled) VALUES(?,'sample',?,?,?,?,1)",
      )
      .run(id, id, id, at, at);
    sql
      .prepare(
        "INSERT INTO key_policy(id,daily,external,tail) VALUES(?,10,1,'synthetic-tail-canary')",
      )
      .run(id);
  }
  function request(
    owner: string,
    start: number,
    options: {
      code?: number;
      model?: string;
      provider?: string;
      status?: string;
      latency?: number;
      play?: boolean;
      ttft?: number;
      tokens?: number;
    } = {},
  ) {
    const id = crypto.randomUUID();
    const {
      status = 'ok',
      latency = 250,
      provider = 'openai',
      model = 'mini',
      code = 200,
      play,
      ttft,
      tokens = 50,
    } = options;
    sql
      .prepare(
        'INSERT INTO requests(id,owner,key_id,provider,model,status,code,started,latency,input,output) VALUES(?,?,?,?,?,?,?,?,?,?,?)',
      )
      .run(
        id,
        owner,
        play ? 'playground' : owner,
        provider,
        model,
        status,
        code,
        start,
        latency,
        tokens,
        tokens,
      );
    if (ttft !== undefined)
      sql
        .prepare(
          'INSERT INTO inference_timings(id,version,streamed,duration,first_output,first_text,finalized,outcome) VALUES(?,1,1,?,?,?,1,?)',
        )
        .run(id, latency, ttft, ttft, status);
    return id;
  }
  function report(now = monday, options = config) {
    return gatewayTotals(db, now, 7, options);
  }
  return { db, sql, member, key, request, report };
}

export function capture(
  f: ReturnType<typeof market>,
  owner: string,
  at: number,
  options: {
    amount?: number;
    approved?: number;
    alternate?: boolean;
    alias?: string;
    ttft?: number;
    latency?: number;
    node?: string;
    issued?: boolean;
  } = {},
) {
  const {
    amount = 1250,
    approved = 1000,
    alternate = false,
    alias = 'first',
    ttft = 100,
    latency = 1000,
    node = seller,
    issued = true,
  } = options;
  const id = f.request(owner, at, {
    model: alias,
    provider: 'managed',
    latency,
    ttft,
  });
  const row = f.sql
    .prepare(
      'SELECT available FROM credit_ledger WHERE owner=? ORDER BY seq DESC LIMIT 1',
    )
    .get(owner);
  const before = Number(row?.available ?? 0);
  const insert = f.sql.prepare(
    'INSERT INTO credit_ledger(operation,owner,kind,ref,amount,available,held,created) VALUES(?,?,?,?,?,?,?,?)',
  );
  if (issued) {
    f.sql
      .prepare(
        "INSERT INTO credit_orders(id,owner,method,cents,created) VALUES(?,?,'usdc',100,?)",
      )
      .run('order-' + id, owner, at - 2);
    insert.run(
      'topup/order-' + id,
      owner,
      'topup',
      'order-' + id,
      1_000_000,
      before + 1_000_000,
      0,
      at - 1,
    );
    f.sql
      .prepare('UPDATE credit_ledger SET proof=? WHERE operation=?')
      .run('usdc/mock-' + id, 'topup/order-' + id);
  }
  const available = before + (issued ? 1_000_000 : 0);
  insert.run('hold/' + id, owner, 'hold', id, 5000, available - 5000, 5000, at);
  insert.run(
    'end/' + id,
    owner,
    'capture',
    id,
    amount,
    available - amount,
    0,
    at + latency,
  );
  f.sql
    .prepare(
      `INSERT INTO managed_calls(id,operation,owner,key_id,seller,alias,model,transport,input_rate,output_rate,max_input,max_output,ceiling,created,review,resolved,cost,input,output,approved,cumulative,deposit,batch_id)
 VALUES(?,?,?,?,?,?,'hidden-vendor-model','https','10','10',500,100,5000,?,?,?,?,50,50,?,'94000','1000000','private-batch')`,
    )
    .run(
      id,
      id,
      owner,
      owner,
      node,
      alias,
      at,
      at + 10000,
      at + latency,
      amount,
      String(approved),
    );
  f.sql
    .prepare('INSERT INTO product_choices VALUES(?,?,?,?)')
    .run(id, owner, Number(alternate), at);
  return id;
}
