import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { promises as fs } from 'node:fs';
import { syncBuiltinESMExports } from 'node:module';
import { test, type TestContext } from 'node:test';
import { zstdCompressSync, zstdDecompressSync } from 'node:zlib';

import { BATCH_SESSION_DEFAULTS } from '@gyblos/config/batch-session';
import {
  batchSellerBuyerPaths,
  batchSellerPathsIn,
} from '@gyblos/config/home-payments';
import {
  createBatchBuyer,
  inspectBatchSession,
} from '@gyblos/payments-upto/batch-session';
import { SESSION_CODES } from '@gyblos/protocol/payment-session';
import {
  ensurePrivatePaymentPaths,
  writePrivateFile,
} from '@gyblos/runtime/private-file';

import { sessionRig } from './support/batch-session';
import { cliE2eSellerSummary } from './support/cli-e2e-seller-channel';
import { blockIntent } from './support/session-block-intent';

async function padJournal(state: string) {
  const raw: unknown = JSON.parse(await fs.readFile(state, 'utf8'));
  assert.ok(
    raw &&
      typeof raw === 'object' &&
      'pending' in raw &&
      raw.pending &&
      typeof raw.pending === 'object',
  );
  await writePrivateFile(
    state,
    JSON.stringify({
      ...raw,
      pending: { ...raw.pending, padding: '0'.repeat(16 * 1024) },
    }),
    BATCH_SESSION_DEFAULTS.stateBytes,
  );
}

async function populated(t: TestContext, pad = false) {
  const f = await sessionRig({ maxInFlight: 128, depositAtomic: '30000' });
  const buyers = [f.buyer];
  t.after(async () => {
    for (const handle of buyers) await handle.dispose();
    await f.dispose();
    await fs.rm(f.root, { recursive: true });
  });
  async function reopen() {
    const buyer = await createBatchBuyer(f.buyerOptions);
    buyers.push(buyer);
    return buyer;
  }
  await f.open();
  const { paths } = f.buyerOptions;
  let buyer = f.buyer;
  if (pad) {
    await buyer.dispose();
    await padJournal(paths.state);
    buyer = await reopen();
    await buyer.beginBlocks(f.request(43));
  } else {
    for (let index = 1; index <= 80; index++)
      await buyer.beginBlocks(f.request(index));
  }

  const intent = blockIntent(f.request(43), 0, '30', true);
  return { ...f, buyer, paths, intent, reopen };
}

void test('H64 compression bounds durable bytes and recovers the exact approval and sibling holds', async (t) => {
  const f = await populated(t);
  const before = await fs.stat(f.paths.state);
  assert.ok(before.size < 12 * 1024);
  const voucher = await f.buyer.approveBlock(f.intent, '30');
  const after = await fs.stat(f.paths.state);
  assert.ok(after.size < 12 * 1024);
  assert.equal(
    (await inspectBatchSession(f.paths))?.snapshot.cumulativeAtomic,
    '30',
  );
  await f.buyer.dispose();
  const buyer = await f.reopen();
  assert.deepEqual(await buyer.recoverBlockApproval(), {
    intent: f.intent,
    voucher,
  });
  await buyer.acknowledgeBlock(f.intent);
  assert.equal(buyer.snapshot().reservedAtomic, '15800');
  assert.equal(
    (await inspectBatchSession(f.paths))?.snapshot.reservedAtomic,
    '15800',
  );
});

void test('H64 compressed snapshots preserve interleaved totals, sibling reservations and the last signed pending block', async (t) => {
  const f = await populated(t);
  for (let index = 1; index <= 44; index++) {
    const intent = blockIntent(
      f.request(index),
      0,
      '1',
      true,
      String(index - 1),
    );
    await f.buyer.approveBlock(intent, '1');
    await f.buyer.acknowledgeBlock(intent);
  }
  const after = await fs.stat(f.paths.state);
  assert.ok(after.size < BATCH_SESSION_DEFAULTS.stateBytes);
  const last = blockIntent(f.request(45), 0, '10', true, '44');
  const voucher = await f.buyer.approveBlock(last, '10');
  const snapshot = f.buyer.snapshot();
  assert.equal(snapshot.cumulativeAtomic, '54');
  await f.buyer.dispose();
  const buyer = await f.reopen();
  assert.deepEqual(buyer.snapshot(), snapshot);
  assert.deepEqual(await buyer.recoverBlockApproval(), {
    intent: last,
    voucher,
  });
});

void test('H64 a seller restores compressed checkpoints, accepts one voucher and closes back to plain JSON', async (t) => {
  const f = await populated(t, true);
  const paths = f.sellerOptions.paths;
  const peer = f.terms.buyerNodeId;
  await f.seller().dispose();
  await padJournal(paths.state);
  await f.restart();
  await f.seller().reserveBlocks(f.request(43), peer);
  await f.seller().checkpoint(f.intent);
  const checkpoint: unknown = JSON.parse(
    await fs.readFile(paths.state, 'utf8'),
  );
  assert.ok(
    checkpoint && typeof checkpoint === 'object' && 'codec' in checkpoint,
  );
  await f.restart();
  const voucher = await f.buyer.approveBlock(f.intent, '30');
  await f.seller().acceptBlock(f.intent, voucher, peer);
  await f.restart();
  await f.seller().acceptBlock(f.intent, voucher, peer);
  await f.buyer.acknowledgeBlock(f.intent);
  const home = { GYBLOS_HOME: f.root };
  const target = batchSellerBuyerPaths(batchSellerPathsIn(home), peer);
  await ensurePrivatePaymentPaths(target);
  await writePrivateFile(
    target.state,
    await fs.readFile(paths.state, 'utf8'),
    BATCH_SESSION_DEFAULTS.stateBytes,
  );
  const summary = await cliE2eSellerSummary(home);
  assert.equal(summary.blockWindow, 128);
  assert.equal(summary.snapshot.cumulativeAtomic, '30');
  assert.equal((await f.seller().close()).chargedAtomic, '30');
  const closed: unknown = JSON.parse(await fs.readFile(paths.state, 'utf8'));
  assert.ok(closed && typeof closed === 'object' && !('codec' in closed));
  assert.equal(
    (await inspectBatchSession(paths))?.snapshot.cumulativeAtomic,
    '30',
  );
});

void test('H64 damaged compressed data, extra fields and modified opening records fail closed', async (t) => {
  const f = await populated(t, true);
  await f.buyer.approveBlock(f.intent, '30');
  await f.buyer.dispose();
  const saved = await fs.readFile(f.paths.state, 'utf8');
  const doc: unknown = JSON.parse(saved);
  assert.ok(
    doc &&
      typeof doc === 'object' &&
      'packed' in doc &&
      typeof doc.packed === 'string' &&
      'opening' in doc &&
      'bytes' in doc &&
      typeof doc.bytes === 'number' &&
      'codec' in doc &&
      typeof doc.codec === 'string',
  );
  const { codec, opening, bytes } = doc;
  const compressed = Buffer.from(doc.packed, 'base64');
  const text = zstdDecompressSync(compressed, {
    maxOutputLength: BATCH_SESSION_DEFAULTS.stateBytes,
  }).toString('utf8');
  const oversized = text.replace(
    '0'.repeat(16 * 1024),
    '0'.repeat(BATCH_SESSION_DEFAULTS.stateBytes),
  );
  assert.ok(oversized.length > BATCH_SESSION_DEFAULTS.stateBytes);
  const invalid = Buffer.from(text);
  const padding = invalid.indexOf('0'.repeat(16 * 1024));
  assert.ok(padding >= 0);
  invalid[padding] = 0xff;
  function alternate(data: Buffer, length = bytes) {
    const packed = data.toString('base64');
    const digest = createHash('sha256')
      .update(codec)
      .update(String(length))
      .update(JSON.stringify(opening))
      .update(packed)
      .digest('hex');
    return JSON.stringify({ codec, bytes: length, opening, packed, digest });
  }
  assert.ok(alternate(compressed) === saved);
  for (const text of [
    alternate(compressed, bytes - 1),
    alternate(compressed, BATCH_SESSION_DEFAULTS.stateBytes + 1),
    alternate(zstdCompressSync(invalid)),
    alternate(zstdCompressSync(oversized), BATCH_SESSION_DEFAULTS.stateBytes),
    alternate(Buffer.concat([compressed, Buffer.of(0)])),
    alternate(Buffer.concat([compressed, zstdCompressSync(' ')])),
    saved.slice(0, -1),
    JSON.stringify({ ...doc, packed: doc.packed.slice(4) }),
    JSON.stringify({ ...doc, opening: null }),
    JSON.stringify({ ...doc, codec: 'unknown' }),
    JSON.stringify({ ...doc, extra: true }),
  ]) {
    await writePrivateFile(
      f.paths.state,
      text,
      BATCH_SESSION_DEFAULTS.stateBytes,
    );
    await assert.rejects(inspectBatchSession(f.paths), {
      code: SESSION_CODES.UNAVAILABLE,
    });
    await assert.rejects(createBatchBuyer(f.buyerOptions), {
      code: SESSION_CODES.UNAVAILABLE,
    });
  }
});

for (const [offset, phase] of [
  'intent',
  'voucher',
  'acknowledgement',
].entries())
  for (const afterRename of [false, true]) {
    void test(
      'H64 interruption ' +
        (afterRename ? 'after' : 'before') +
        ' ' +
        phase +
        ' rename preserves the last durable approval',
      async (t) => {
        const f = await populated(t, true);
        const rename = fs.rename;
        let attempts = 0;
        t.mock.method(
          fs,
          'rename',
          async (...args: Parameters<typeof fs.rename>) => {
            if (String(args[1]) !== f.paths.state || attempts++ < offset)
              return rename(...args);
            if (afterRename) await rename(...args);
            throw new Error('synthetic process interruption');
          },
        );
        syncBuiltinESMExports();
        try {
          const publish = async () => {
            await f.buyer.approveBlock(f.intent, '30');
            await f.buyer.acknowledgeBlock(f.intent);
          };
          await assert.rejects(publish(), { code: SESSION_CODES.UNAVAILABLE });
          await assert.rejects(f.buyer.beginBlocks(f.request(81)), {
            code: SESSION_CODES.UNAVAILABLE,
          });
          assert.equal(attempts, offset + 1);
        } finally {
          t.mock.restoreAll();
          syncBuiltinESMExports();
        }
        await f.buyer.dispose();
        const buyer = await f.reopen();
        const durable = offset + Number(afterRename);
        assert.equal(
          buyer.snapshot().cumulativeAtomic,
          durable >= 2 ? '30' : '0',
        );
        const recovered = await buyer.recoverBlockApproval();
        if (durable === 2) {
          assert.deepEqual(recovered?.intent, f.intent);
          assert.equal(recovered?.voucher.maxClaimableAmount, '30');
        } else assert.equal(recovered, undefined);
        if (durable < 3) {
          const voucher = await buyer.approveBlock(f.intent, '30');
          if (recovered) assert.deepEqual(voucher, recovered.voucher);
          await buyer.acknowledgeBlock(f.intent);
        }
        assert.equal(buyer.snapshot().cumulativeAtomic, '30');
        assert.equal(buyer.snapshot().reservedAtomic, '0');
      },
    );
  }
