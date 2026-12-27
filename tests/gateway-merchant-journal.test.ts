import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import {
  chmodSync,
  linkSync,
  readFileSync,
  rmSync,
  statSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { test } from 'node:test';

import { FILE_MODES } from '@gyblos/config/limits';
import {
  JOURNAL_PHASE,
  journalCharges,
  journalManifest,
  openMerchantJournal,
} from '@gyblos/gateway/merchant-journal';
import { P2P_ROLES } from '@gyblos/protocol/constants';

import {
  fixture,
  hex,
  line,
  manifest,
  result,
} from './support/gateway-merchant-journal';

void test('a merchant journal restarts at each phase and never dispatches a line twice', (t) => {
  const { open } = fixture(t);
  const plan = manifest();
  const [first, last] = plan.lines;
  assert.ok(first && last);
  const a = open();
  assert.equal(a.begin(plan), true);
  const intent = a.active(plan.channelId);
  assert.ok(intent);
  assert.equal(intent.phase, JOURNAL_PHASE.INTENT);
  const id = intent.batchId;
  a.close();
  const b = open();
  assert.equal(b.begin({ ...plan, batchId: id }), false);
  assert.equal(b.reserve(id), true);
  assert.equal(b.reserve(id), false);
  assert.equal(b.start(id, last.requestId), true);
  b.close();
  const c = open();
  assert.equal(c.start(id, last.requestId), false);
  assert.deepEqual(c.get(id)?.started, [last.requestId]);
  assert.equal(c.record(id, result(last.requestId)), true);
  assert.equal(c.record(id, result(last.requestId)), false);
  assert.throws(() => c.record(id, result(last.requestId, '17')));
  assert.equal(c.start(id, first.requestId), true);
  assert.equal(c.record(id, result(first.requestId, '24')), true);
  const ready = c.active(plan.channelId);
  assert.equal(ready?.phase, JOURNAL_PHASE.READY);
  assert.deepEqual(ready?.results, [
    { ...result(first.requestId, '24'), unsent: false },
    { ...result(last.requestId), unsent: false },
  ]);
  assert.throws(() => c.approve(id, '46'));
  assert.equal(c.approve(id, '47'), true);
  c.close();
  const d = open();
  assert.equal(d.get(id)?.phase, JOURNAL_PHASE.APPROVED);
  assert.equal(d.approve(id, '47'), false);
  assert.throws(() => d.approve(id, '48'));
  assert.equal(d.acknowledge(id), true);
  assert.equal(d.active(plan.channelId), undefined);
  d.close();
  const e = open();
  assert.equal(e.acknowledge(id), false);
  assert.equal(e.begin(plan), false);
  assert.equal(e.get(id)?.phase, JOURNAL_PHASE.ACKNOWLEDGED);
  assert.equal(e.get(id)?.cumulativeAtomic, '47');
  assert.equal(e.start(id, last.requestId), false);
  assert.throws(() => e.begin({ ...plan, lines: [line()] }));
  assert.equal(e.begin({ ...plan, baseAtomic: '47', lines: [line()] }), true);
});
void test('concurrent owners cannot replace an uncertain batch or reuse request IDs across channels', (t) => {
  const { open } = fixture(t);
  const a = open();
  const b = open();
  const plan = manifest();
  const [first, last] = plan.lines;
  assert.ok(first && last);
  assert.equal(a.begin(plan), true);
  const id = b.active(plan.channelId)?.batchId;
  assert.ok(id);
  assert.throws(() => a.start(id, first.requestId));
  a.reserve(id);
  assert.throws(() => b.decline(id));
  assert.throws(() => b.record(id, result(first.requestId)));
  assert.equal(a.start(id, first.requestId), true);
  assert.equal(b.start(id, first.requestId), false);
  assert.throws(() => b.start(id, randomUUID()));
  assert.throws(() => b.approve(id, '8'));
  assert.throws(() => b.acknowledge(id));
  assert.throws(() => b.begin({ ...plan, lines: [line()] }));
  const separate = manifest();
  const free = separate.lines[0];
  assert.ok(free);
  assert.throws(() => b.begin({ ...separate, lines: [free, last] }));
  assert.equal(a.active(separate.channelId), undefined);
  assert.equal(a.begin(separate), true);
  assert.equal(b.active(plan.channelId)?.phase, JOURNAL_PHASE.RESERVED);
  assert.equal(a.unsent(id, last.requestId), true);
  assert.equal(b.unsent(id, last.requestId), false);
  assert.equal(a.start(id, last.requestId), false);
  assert.throws(() => a.record(id, result(last.requestId, '0')));
  assert.equal(a.record(id, result(first.requestId)), true);
  assert.throws(() => a.unsent(id, first.requestId));
  assert.deepEqual(b.get(id)?.results.at(-1), {
    requestId: last.requestId,
    input: 0,
    output: 0,
    chargedAtomic: '0',
    unsent: true,
  });
  assert.equal(b.approve(id, '23'), true);
  assert.throws(() => a.begin({ ...plan, lines: [line()] }));
});
void test('a close can decline started lines only with complete unsent evidence at the unchanged amount', (t) => {
  const { open } = fixture(t);
  const db = open();
  for (const mixed of [true, false]) {
    const plan = manifest();
    const [first, last] = plan.lines;
    assert.ok(first && last);
    db.begin(plan);
    const id = db.active(plan.channelId)?.batchId;
    assert.ok(id);
    db.reserve(id);
    db.startAll(id);
    const proof = {
      channelId: plan.channelId,
      chargedAtomic: plan.baseAtomic,
      refundedAtomic: '992',
      transaction: 'synthetic-final-close',
    };
    db.unsent(id, first.requestId);
    assert.throws(() => db.declineClosed(id, proof));
    if (mixed) {
      db.record(id, result(last.requestId, '0'));
      assert.throws(() => db.declineClosed(id, proof));
      continue;
    }
    db.unsent(id, last.requestId);
    assert.throws(() => db.declineClosed(id, { ...proof, chargedAtomic: '9' }));
    assert.throws(() =>
      db.declineClosed(id, { ...proof, channelId: manifest().channelId }),
    );
    db.declineClosed(id, proof);
    const entry = db.get(id);
    assert.equal(entry?.phase, JOURNAL_PHASE.DECLINED);
    assert.deepEqual(entry.started, [first.requestId, last.requestId]);
    assert.equal(db.active(plan.channelId), undefined);
    assert.equal(db.start(id, first.requestId), false);
  }
});

void test('a declined intent never becomes a reservation or exposes a line for reuse', (t) => {
  const { open } = fixture(t);
  const db = open();
  const plan = manifest(1);
  db.begin(plan);
  const id = db.active(plan.channelId)?.batchId;
  assert.ok(id);
  assert.equal(db.decline(id), true);
  assert.equal(db.decline(id), false);
  assert.equal(db.active(plan.channelId), undefined);
  assert.equal(db.get(id)?.phase, JOURNAL_PHASE.DECLINED);
  assert.throws(() => db.reserve(id));
  assert.throws(() => db.begin({ ...manifest(), lines: plan.lines }));
  assert.equal(db.begin({ ...plan, lines: [line()] }), true);
});
void test('merchant journals enforce the manifest, bounded integers and independent roles', (t) => {
  const { settings, open } = fixture(t);
  const db = open();
  const plan = manifest(1);
  const item = plan.lines[0];
  assert.ok(item);
  assert.throws(() => db.begin({ ...plan, batchId: hex().slice(0, 32) }));
  assert.throws(() => db.begin({ ...plan, lines: [item, item] }));
  assert.throws(() => db.begin(manifest(201)));
  assert.throws(() =>
    openMerchantJournal({ ...settings, role: P2P_ROLES.SELLER }),
  );
  assert.throws(() => openMerchantJournal({ ...settings, buyerNodeId: hex() }));
  assert.throws(() =>
    openMerchantJournal({ ...settings, sellerNodeId: hex() }),
  );
  assert.equal(db.begin(plan), true);
  const id = db.active(plan.channelId)?.batchId;
  assert.ok(id);
  db.reserve(id);
  db.start(id, item.requestId);
  for (const value of ['126', '-1', '0.1', '01', '18446744073709551616'])
    assert.throws(() => db.record(id, result(item.requestId, value)));
  for (const value of [-1, 1.1, Number.MAX_SAFE_INTEGER])
    assert.throws(() =>
      db.record(id, { ...result(item.requestId), input: value }),
    );
  assert.equal(db.get(id)?.results.length, 0);
  assert.equal(db.record(id, result(item.requestId, '125')), true);
  db.close();
  assert.equal(open().get(id)?.phase, JOURNAL_PHASE.READY);
});
void test('a complete 200-line batch survives reverse order with one precise cumulative amount', (t) => {
  const { open } = fixture(t);
  const plan = manifest(200, '9007199254740993');
  const db = open();
  db.begin(plan);
  const id = db.active(plan.channelId)?.batchId;
  assert.ok(id);
  db.reserve(id);
  assert.equal(db.startAll(id), true);
  const responses = [...plan.lines]
    .reverse()
    .map(({ requestId }) => ({ ...result(requestId), unsent: false }));
  assert.equal(db.recordMany(id, responses), true);
  const expected = '9007199254743993';
  assert.equal(db.approve(id, expected), true);
  db.close();
  const recovered = open();
  assert.equal(recovered.get(id)?.results.length, 200);
  assert.equal(recovered.get(id)?.cumulativeAtomic, expected);
  assert.equal(recovered.acknowledge(id), true);
});
void test('the private SQLite journal refuses unrelated files, links and damaged monetary evidence', (t) => {
  const { settings, open, root } = fixture(t);
  const { path } = settings;
  const other = join(root, 'other');
  writeFileSync(other, 'private-canary', { mode: FILE_MODES.privateFile });
  symlinkSync(other, path);
  assert.throws(open);
  assert.equal(readFileSync(other, 'utf8'), 'private-canary');
  rmSync(path);
  const db = open();
  const plan = manifest(1);
  db.begin(plan);
  db.close();
  if (process.platform !== 'win32') {
    assert.equal(
      statSync(path).mode & FILE_MODES.permissionMask,
      FILE_MODES.privateFile,
    );
    chmodSync(path, 0o644);
    assert.throws(open);
    chmodSync(path, FILE_MODES.privateFile);
  }
  const link = join(root, 'linked');
  linkSync(path, link);
  assert.throws(open);
  rmSync(link);
  const changed = new DatabaseSync(path);
  changed.exec("UPDATE lines SET maximum='100'");
  changed.close();
  assert.throws(() => open().active(plan.channelId));
});
void test('unknown outcomes preserve the active channel and a new seller file stands alone', (t) => {
  const { settings, open, root } = fixture(t);
  const buyer = open();
  const seller = openMerchantJournal({
    ...settings,
    role: P2P_ROLES.SELLER,
    path: join(root, 'seller.db'),
  });
  t.after(() => seller.close());
  const plan = manifest(1, '0');
  const item = plan.lines[0];
  assert.ok(item);
  buyer.begin(plan);
  seller.begin(plan);
  const id = buyer.active(plan.channelId)?.batchId;
  assert.ok(id);
  assert.equal(seller.active(plan.channelId)?.batchId, id);
  buyer.reserve(id);
  buyer.start(id, item.requestId);
  seller.reserve(id);
  seller.start(id, item.requestId);
  seller.record(id, result(item.requestId));
  seller.approve(id, '15');
  seller.acknowledge(id);
  buyer.close();
  const recovered = open();
  assert.equal(seller.active(plan.channelId), undefined);
  assert.throws(() =>
    recovered.begin({ ...plan, baseAtomic: '15', lines: [line()] }),
  );
  assert.equal(recovered.start(id, item.requestId), false);
  assert.equal(recovered.active(plan.channelId)?.results.length, 0);
  recovered.record(id, result(item.requestId));
  recovered.approve(id, '15');
  recovered.acknowledge(id);
  assert.deepEqual(recovered.get(id), seller.get(id));
});
void test('unrelated SQLite files and invalid role boundaries are never reinitialized', (t) => {
  const { settings, open } = fixture(t);
  const db = new DatabaseSync(settings.path);
  db.exec('CREATE TABLE original (id INTEGER PRIMARY KEY)');
  db.close();
  chmodSync(settings.path, FILE_MODES.privateFile);
  assert.throws(open);
  const view = new DatabaseSync(settings.path);
  assert.deepEqual(
    view
      .prepare("SELECT name FROM sqlite_schema WHERE type='table'")
      .all()
      .map((row) => row.name),
    ['original'],
  );
  view.close();
  assert.throws(() => openMerchantJournal({ ...settings, path: ':memory:' }));
});
void test('the buyer dispatches one batch and persists results as one atomic group', (t) => {
  const { open } = fixture(t);
  const db = open();
  const plan = manifest(200);
  db.begin(plan);
  const first = plan.lines[0];
  const id = db.active(plan.channelId)?.batchId;
  assert.ok(id && first);
  assert.throws(() => db.startAll(id));
  db.reserve(id);
  assert.equal(db.startAll(id), true);
  assert.equal(db.startAll(id), false);
  assert.equal(db.start(id, first.requestId), false);
  const lines = plan.lines.map(({ requestId }) => ({
    ...result(requestId),
    unsent: false,
  }));
  const changed = { ...result(first.requestId, '126'), unsent: false };
  assert.throws(() => db.recordMany(id, [...lines.slice(1), changed]));
  assert.equal(db.get(id)?.results.length, 0);
  assert.throws(() =>
    db.recordMany(id, [
      ...lines.slice(1),
      { ...result(plan.lines.at(-1)?.requestId ?? ''), unsent: false },
    ]),
  );
  assert.equal(db.get(id)?.results.length, 0);
  assert.equal(db.recordMany(id, [...lines].reverse()), true);
  assert.equal(db.recordMany(id, lines), false);
  db.approve(id, '3008');
  db.acknowledge(id);
  db.close();
  const recovered = open();
  const owner = recovered.findRequest(first.requestId);
  assert.ok(owner);
  assert.deepEqual(journalManifest(owner), plan);
  assert.deepEqual(
    journalCharges(owner),
    lines.map(({ requestId, chargedAtomic }) => ({ requestId, chargedAtomic })),
  );
  assert.equal(recovered.findRequest(randomUUID()), undefined);
  assert.throws(() => recovered.findRequest('not-a-request'));
  assert.equal(recovered.startAll(id), false);
});
void test('status recovers one in-flight group by request ID and never repeats a partial dispatch', (t) => {
  const { open } = fixture(t);
  const db = open();
  const plan = manifest(2);
  const [first, last] = plan.lines;
  assert.ok(first && last);
  db.begin(plan);
  const id = db.findRequest(first.requestId)?.batchId;
  assert.ok(id);
  db.reserve(id);
  db.start(id, first.requestId);
  assert.equal(db.startAll(id), false);
  assert.deepEqual(db.get(id)?.started, [first.requestId]);
  assert.equal(
    db.recordMany(id, [
      { ...result(first.requestId), unsent: false },
      {
        requestId: last.requestId,
        input: 0,
        output: 0,
        chargedAtomic: '0',
        unsent: true,
      },
    ]),
    true,
  );
  assert.equal(db.get(id)?.phase, JOURNAL_PHASE.READY);
});
