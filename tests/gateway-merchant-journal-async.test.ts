import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { copyFileSync } from 'node:fs';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { test } from 'node:test';

import {
  JOURNAL_PHASE,
  openMerchantJournal,
} from '@gyblos/gateway/merchant-journal';

import { fixture, manifest, result } from './support/gateway-merchant-journal';

void test('seller dispatch and result promises resolve only after durable groups of 200 have committed', async (t) => {
  const { open } = fixture(t);
  const db = open();
  const observer = open();
  const plan = manifest(200);
  db.begin(plan);
  const id = db.active(plan.channelId)?.batchId;
  assert.ok(id);
  db.reserve(id);
  const starts = await Promise.all(
    plan.lines.map((line) => db.startAsync(id, line.requestId)),
  );
  assert.equal(starts.every(Boolean), true);
  assert.equal(observer.get(id)?.started.length, plan.lines.length);
  const outcomes = await Promise.all(
    [...plan.lines]
      .reverse()
      .map((line) => db.recordAsync(id, result(line.requestId))),
  );
  assert.equal(outcomes.every(Boolean), true);
  assert.equal(observer.get(id)?.phase, JOURNAL_PHASE.READY);
  db.approve(id, '3008');
  db.close();
  assert.equal(observer.get(id)?.cumulativeAtomic, '3008');
});

void test('coalesced operations reject one invalid line without dispatching invalid or repeated work', async (t) => {
  const { open } = fixture(t);
  const db = open();
  const plan = manifest();
  const [first, last] = plan.lines;
  assert.ok(first && last);
  db.begin(plan);
  const id = db.active(plan.channelId)?.batchId;
  assert.ok(id);
  db.reserve(id);
  const values = await Promise.all([
    db.startAsync(id, first.requestId),
    assert.rejects(db.startAsync(id, randomUUID())),
    db.startAsync(id, first.requestId),
  ]);
  assert.deepEqual(values, [true, undefined, false]);
  const mutable = result(first.requestId);
  const pending = db.recordAsync(id, mutable);
  mutable.chargedAtomic = '888';
  const posted = await Promise.all([
    pending,
    assert.rejects(db.recordAsync(id, result(first.requestId, '18'))),
    db.unsentAsync(id, last.requestId),
    db.unsentAsync(id, last.requestId),
  ]);
  assert.deepEqual(posted, [true, undefined, true, false]);
  assert.equal(db.approve(id, '23'), true);
});

void test('closing the seller journal rejects pending groups and leaves prior dispatch evidence intact', async (t) => {
  const { open } = fixture(t);
  const db = open();
  const plan = manifest();
  const [first, last] = plan.lines;
  assert.ok(first && last);
  db.begin(plan);
  const id = db.active(plan.channelId)?.batchId;
  assert.ok(id);
  db.reserve(id);
  assert.equal(await db.startAsync(id, first.requestId), true);
  const queued = [
    db.startAsync(id, last.requestId),
    db.recordAsync(id, result(first.requestId)),
  ];
  db.close();
  for (const promise of queued) await assert.rejects(promise);
  await assert.rejects(db.startAsync(id, last.requestId));
  const restored = open();
  assert.deepEqual(restored.get(id)?.started, [first.requestId]);
  assert.equal(restored.get(id)?.results.length, 0);
});

void test('a failed shared commit rolls back every dispatch and does not expose raw SQLite errors', async (t) => {
  const { open, settings } = fixture(t);
  const db = open();
  const plan = manifest();
  const [first, last] = plan.lines;
  assert.ok(first && last);
  db.begin(plan);
  const id = db.active(plan.channelId)?.batchId;
  assert.ok(id);
  db.reserve(id);
  const external = new DatabaseSync(settings.path);
  external.exec(
    "CREATE TRIGGER stop_second BEFORE UPDATE ON lines WHEN NEW.started=1 AND EXISTS(SELECT 1 FROM lines WHERE started=1) BEGIN SELECT RAISE(ABORT,'synthetic-private-canary'); END",
  );
  const errors = await Promise.allSettled([
    db.startAsync(id, first.requestId),
    db.startAsync(id, last.requestId),
  ]);
  for (const value of errors) {
    assert.equal(value.status, 'rejected');
    assert.doesNotMatch(String(value.reason), /private-canary/);
  }
  external.close();
  assert.deepEqual(db.get(id)?.started, []);
});
void test('an uncheckpointed SQLite log preserves dispatch after a crash and excludes message content', async (t) => {
  const { settings, root, open } = fixture(t);
  const plan = manifest(1);
  const [first] = plan.lines;
  assert.ok(first);
  const db = open();
  db.begin(plan);
  const id = db.active(plan.channelId)?.batchId;
  assert.ok(id);
  db.reserve(id);
  await db.startAsync(id, first.requestId);
  const path = join(root, 'recover.sqlite');
  copyFileSync(settings.path, path);
  copyFileSync(settings.path + '-wal', path + '-wal');
  const recovered = openMerchantJournal({ ...settings, path });
  t.after(() => recovered.close());
  assert.equal(await recovered.startAsync(id, first.requestId), false);
  const privateValue = {
    ...result(first.requestId),
    message: 'private-message-canary',
    credential: 'private-key-canary',
  };
  assert.equal(await recovered.recordAsync(id, privateValue), true);
  assert.doesNotMatch(JSON.stringify(recovered.get(id)), /private-.*-canary/);
  recovered.close();
  db.close();
});
