import assert from 'node:assert/strict';

import type { Miniflare } from 'miniflare';

import { EVENT } from '@gyblos/sdk-analytics';

interface Pilot {
  gateway: string;
  analytics: string;
  origin: string;
  sign: string;
}
export async function verifyPrepared(
  runtime: Miniflare,
  { gateway, analytics, origin, sign }: Pilot,
) {
  const source = await runtime.getD1Database('DB', gateway);
  const db = await runtime.getD1Database('ANALYTICS_DB', analytics);
  const past = Date.now() - 2 * 86400000;
  const series =
    'WITH RECURSIVE rows(n) AS (SELECT 1 UNION ALL SELECT n+1 FROM rows WHERE n<50000) ';
  await source
    .prepare(
      series +
        "INSERT INTO requests(id,owner,key_id,provider,model,status,started,latency) SELECT 'history-'||n,'isolated-0','api','openai','private','error',?,5 FROM rows",
    )
    .bind(past)
    .run();
  await db
    .prepare(
      series +
        "INSERT INTO analytics_facts(name,owner,operation,version,occurred,received) SELECT ?,?,printf('00000000-0000-4000-8000-%012d',n),1,?,? FROM rows",
    )
    .bind(EVENT.SESSION, crypto.randomUUID(), past, past)
    .run();
  for (const workerName of [gateway, analytics]) {
    const worker = await runtime.getWorker(workerName);
    await worker.scheduled({ cron: '*/5 * * * *', scheduledTime: new Date() });
  }
  for (const store of [source, db])
    assert.equal(
      await store
        .prepare(
          'SELECT count(*) n FROM prepared_reports WHERE checked IS NOT NULL',
        )
        .first('n'),
      2,
    );
  for (const days of [7, 14]) {
    const sent = await source
      .prepare(
        "SELECT json_extract(payload,'$.health.volume.total') n,json_extract(payload,'$.health.volume.fingerprint') digest,json_extract(payload,'$.health.scanned') scanned FROM prepared_reports WHERE days=?",
      )
      .bind(days)
      .first();
    const saved = await db
      .prepare(
        "SELECT json_extract(payload,'$.delivery.total') n,json_extract(payload,'$.delivery.fingerprint') digest FROM prepared_reports WHERE days=?",
      )
      .bind(days)
      .first();
    assert.equal(sent?.n, 10, 'accepted Gateway activity');
    assert.ok(sent?.scanned);
    assert.equal(saved?.n, 10, 'delivered activity');
    assert.ok(
      typeof sent?.digest === 'string' && sent.digest === saved?.digest,
      'summaries agree',
    );
    const result = await runtime.dispatchFetch(origin + '/?days=' + days, {
      headers: { 'Cf-Access-Jwt-Assertion': sign },
    });
    assert.equal(result.status, 200);
    const html = await result.text();
    assert.equal(
      html.match(
        /Delivery (?:unverified|mismatch|pending|matched)|Scanner overdue|Source history gap/,
      )?.[0],
      'Delivery matched',
    );
    assert.match(html, /Prepared at/);
    assert.match(html, /Settlement unverified/);
    assert.doesNotMatch(html, /isolated-|fingerprint|history-1|reader-42/);
  }
  assert.equal(
    await db.prepare('SELECT count(*) n FROM analytics_reads').first('n'),
    2,
  );
}
