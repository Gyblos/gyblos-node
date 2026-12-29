import assert from 'node:assert/strict';
import test, { type TestContext } from 'node:test';

import worker from '@gyblos/gateway/worker';
import { EVENT } from '@gyblos/sdk-analytics';

import { journey } from './support/gateway-journey';

async function burst(t: TestContext, calls: number) {
  const f = await journey(t);
  f.enable();
  const sessionCookie = await f.signin(await f.visit());
  const messages: unknown[] = [];
  const send = async (message: unknown) => {
    messages.push(message);
  };
  const env = Object.assign(f.env, { ANALYTICS_QUEUE: { send } });
  f.db.raw
    .prepare(
      "WITH RECURSIVE xs(i) AS (SELECT 1 UNION ALL SELECT i+1 FROM xs WHERE i<?) INSERT INTO requests(id,owner,key_id,provider,model,status,started,latency) SELECT 'private-call-'||i,owner,'key','test','canary','ok',since,0 FROM product_members,xs",
    )
    .run(calls);
  const completed = () =>
    f.facts().filter((row) => row.name === EVENT.EXTERNAL);
  const consume = (body: unknown) =>
    worker.queue({ messages: [{ body }] }, env);
  return { ...f, sessionCookie, consume, messages, completed };
}

void test('the scheduled source delivers more than 128 verified facts and retries a lost acknowledgement exactly once', async (t) => {
  const f = await burst(t, 640);
  f.lose(true);
  await f.cron();
  f.lose(false);
  await f.cron();
  const calls = f.completed();
  assert.equal(calls.length, 640);
  assert.equal(new Set(calls.map((row) => row.operation)).size, 640);
  assert.equal(
    f.db.raw
      .prepare('SELECT count(*) n FROM product_deliveries WHERE sent IS NULL')
      .get()?.n,
    0,
  );
  assert.ok(f.envelopes.length < 18);
  assert.ok(f.envelopes.every((text) => Buffer.byteLength(text) <= 16384));
});
void test('a payload-free queue resumes a large burst, ignores foreign messages and tolerates duplicate delivery', async (t) => {
  const f = await burst(t, 2650);
  await f.cron();
  assert.equal(f.messages.length, 1);
  assert.deepEqual(f.messages, ['analytics-drain-v1']);
  const sent = f.completed().length;
  assert.ok(sent > 128 && sent < 2650);
  await f.consume({ owner: 'forged' });
  assert.equal(f.completed().length, sent);
  f.setOutage(true);
  await assert.rejects(() => f.consume(f.messages[0]), /delivery/i);
  f.setOutage(false);
  for (let i = 0; i < 5 && i < f.messages.length; i++)
    await f.consume(f.messages[i]);
  assert.equal(f.completed().length, 2650);
  await f.consume(f.messages[0]);
  assert.equal(f.completed().length, 2650);
  assert.ok(f.messages.length <= 4);
});
void test('when queue notification fails, the next scheduled run catches up', async (t) => {
  const f = await burst(t, 1750);
  Object.assign(f.env, {
    ANALYTICS_QUEUE: {
      send: async () => {
        throw Error('queue canary');
      },
    },
  });
  await f.cron();
  await f.cron();
  assert.equal(f.completed().length, 1750);
  assert.equal(f.messages.length, 0);
});

void test('withdrawal erases a participant between pages and deferred wakeups cannot bring back the user', async (t) => {
  const f = await burst(t, 1360);
  await f.cron();
  assert.equal(f.messages.length, 1);
  const response = await f.request(
    '/api/console/analytics/consent',
    { enabled: false },
    f.sessionCookie,
    '',
    f.env.ORIGIN,
    '7',
  );
  assert.equal(response.status, 200);
  await f.consume(f.messages[0]);
  await f.cron();
  assert.equal(f.completed().length, 0);
  assert.equal(
    f.db.raw.prepare('SELECT count(*) n FROM product_deliveries').get()?.n,
    0,
  );
});
void test('the incremental cursor avoids history scans between sweeps and backfills late completions during a sweep', async (t) => {
  const f = await burst(t, 5);
  f.db.raw.exec('UPDATE product_members SET since=since-7200000');
  await f.cron();
  f.db.raw.exec(
    "INSERT INTO requests(id,owner,key_id,provider,model,status,started,latency) SELECT 'late',owner,'key','test','canary','ok',since+1000,1 FROM product_members",
  );
  await f.cron();
  assert.equal(f.completed().length, 5);
  f.db.raw.exec('UPDATE product_progress SET checked=0');
  await f.cron();
  assert.equal(f.completed().length, 6);
});

void test('withdrawal during one delivery prevents all later batches in the same drain', async (t) => {
  const f = await burst(t, 130);
  const writer = f.enable().ANALYTICS_FACTS;
  let withdrawn = 0;
  Object.assign(f.env, {
    ANALYTICS_FACTS: {
      ...writer,
      submitBatch: async (body: string) => {
        const accepted = await writer.submitBatch(body);
        if (!withdrawn)
          withdrawn = (
            await f.request(
              '/api/console/analytics/consent',
              { enabled: false },
              f.sessionCookie,
              '',
              f.env.ORIGIN,
              '7',
            )
          ).status;
        return accepted;
      },
    },
  });
  await f.cron();
  assert.equal(withdrawn, 200);
  assert.equal(f.envelopes.length, 1);
  assert.equal(f.facts().length, 64);
  await f.cron();
  assert.deepEqual(f.facts(), []);
});
