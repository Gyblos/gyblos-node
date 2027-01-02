import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { chmod, mkdtemp, realpath, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test, type TestContext } from 'node:test';
import { fileURLToPath } from 'node:url';

import { build } from 'esbuild';

import { DEVNET, DEVNET_USDC, PROTOCOL_FEE } from '@gyblos/config';
import { canonicalJson } from '@gyblos/protocol';
import {
  CONTROL_METERING_MODES,
  ENGINE_KINDS,
  FREE_EXECUTION_CODES,
  MODEL_IDS,
  OFFER_PRICING_KINDS,
  P2P_ROLES,
  RECEIPT_DISPUTE_FIELDS,
  RECEIPT_OUTCOMES,
  RECEIPT_VERDICTS,
} from '@gyblos/protocol/constants';
import { settlementShares } from '@gyblos/protocol/payment-binding';
import {
  RECEIPT_V2,
  sellerReceiptDigestV2,
  signBuyerReceiptV2,
  signSellerReceiptV2,
  type BuyerReceiptV2,
  type ReceiptV2,
  type SellerReceiptV2,
} from '@gyblos/protocol/receipt-v2';

import {
  buyerRecord,
  receiptSigner,
  sellerRecord,
} from '../support/receipt-fixture';

const seller = receiptSigner();
const buyer = receiptSigner();
const channelId = '1'.repeat(31) + '2';
const pins = [buyer.nodeId, seller.nodeId, channelId, DEVNET, DEVNET_USDC];
const header =
  'sample,phase,path,first_text_ms,total_ms,input_tokens,output_tokens,end_to_end_output_tps,base_atomic,approved_atomic,cumulative_atomic,deposit_atomic,receipt_reference\n';
const id = (n: number) => n.toString(16).padStart(32, '0');
const row = (index: number, base: number, reference = '') =>
  [
    index,
    index === 1 ? 'first' : 'repeat',
    'iroh-direct',
    23,
    500,
    100,
    20,
    '40.00',
    base,
    19,
    base + 19,
    1000000,
    reference,
  ].join(',') + '\n';
const first = header + row(1, 0);
const fee = (n: number) =>
  BigInt(settlementShares(String(n), PROTOCOL_FEE.bps).feeAtomic);

async function pair(
  number: number,
  base: number,
  change?: (s: SellerReceiptV2, b: BuyerReceiptV2) => void,
): Promise<ReceiptV2> {
  const common = sellerRecord(seller.nodeId, buyer.nodeId);
  const record: SellerReceiptV2 = {
    ...common,
    version: RECEIPT_V2.version,
    requestId: id(number),
    requestDigest: id(number).repeat(2),
    engineKind: ENGINE_KINDS.OPENAI,
    selection: { ...common.selection, modelId: MODEL_IDS.QWEN3_6_35B_A3B },
    pricing: {
      kind: OFFER_PRICING_KINDS.PAID,
      prices: { inputAtomicPerMtok: '62400', outputAtomicPerMtok: '624000' },
      network: DEVNET,
      asset: DEVNET_USDC,
    },
    channel: {
      channelId,
      payer: common.owner,
      baseAtomic: String(base),
      cumulativeAtomic: String(base + 19),
      protocolFeeBps: PROTOCOL_FEE.bps,
    },
    amountAtomic: '19',
    feeAtomic: String(fee(base + 19) - fee(base)),
    usage: { ...common.usage, inputTokens: 100, outputTokens: 20 },
  };
  const original = buyerRecord(common, common.requestDigest);
  const observed: BuyerReceiptV2 = {
    ...original,
    version: RECEIPT_V2.version,
    requestId: record.requestId,
    observed: { ...original.observed, inputTokens: 100, outputTokens: 20 },
  };
  change?.(record, observed);
  observed.sellerReceiptDigest = await sellerReceiptDigestV2(record);
  return {
    seller: await signSellerReceiptV2(record, seller.sign),
    buyer: await signBuyerReceiptV2(observed, buyer.sign),
  };
}

const line = (data: unknown) => canonicalJson(data) + '\n';
function snapshot(...pairs: unknown[]) {
  return line({
    schemaVersion: 2,
    role: P2P_ROLES.BUYER,
    nodeId: buyer.nodeId,
    rejectedWrites: 0,
    entries: pairs.map((receipt) => ({
      storedAt: 1,
      uploadedAt: null,
      receipt,
    })),
  });
}

let code: Uint8Array | undefined;
async function runner(t: TestContext) {
  const dir = await mkdtemp(join(await realpath(tmpdir()), 'gyblos-proof-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const cli = join(dir, 'verify.mjs');
  code ??= (
    await build({
      entryPoints: [
        fileURLToPath(
          new URL(
            '../../lab/tools/gyblos-benchmark-receipts.ts',
            import.meta.url,
          ),
        ),
      ],
      bundle: true,
      platform: 'node',
      format: 'esm',
      target: 'node24',
      write: false,
      logLevel: 'silent',
    })
  ).outputFiles[0]!.contents;
  await writeFile(cli, code);
  let run = 0;
  return async (
    receipts: string,
    csv = first,
    args = pins,
    smoke?: string,
    writable = false,
  ) => {
    const copy = join(dir, 'copy-' + ++run + '.json');
    await writeFile(copy, receipts, { mode: 0o600 });
    if (!writable) await chmod(copy, 0o400);
    await writeFile(join(dir, 'rows.csv'), csv);
    if (smoke !== undefined) await writeFile(join(dir, 'smoke.csv'), smoke);
    const result = spawnSync(
      process.execPath,
      [
        cli,
        csv === '--progress' ? '--progress' : 'rows.csv',
        copy,
        ...args,
        ...(smoke !== undefined ? ['--smoke', 'smoke.csv'] : []),
      ],
      { cwd: dir, env: { HOME: dir }, encoding: 'utf8', timeout: 15000 },
    );
    assert.ifError(result.error);
    assert.doesNotMatch(
      result.stdout + result.stderr,
      /private-canary|signature|requestDigest/,
    );
    if (result.status === 0) {
      assert.equal(result.stderr, '');
      const report: unknown = JSON.parse(result.stdout);
      return report;
    }
    assert.equal(result.status, 1);
    assert.equal(result.stdout, '');
    assert.match(result.stderr, /verification failed/i);
    return null;
  };
}

void test('offline bundle matches shuffled signed intervals, never clocks or receipt order, across a smoke and six samples', async (t) => {
  const run = await runner(t);
  const pairs = await Promise.all(
    Array.from({ length: 7 }, (_, i) => pair(i + 1, 19 * i)),
  );
  const report = await run(
    snapshot(...pairs.reverse()),
    header +
      Array.from({ length: 6 }, (_, i) =>
        row(i + 1, (i + 1) * 19, id(i + 2)),
      ).join(''),
    pins,
    first,
  );
  assert.deepEqual(report, {
    evidence: 'dual-signed-paid-receipts',
    settlement: 'unverified',
    samples: 6,
    smoke: true,
    baseAtomic: '0',
    approvedAtomic: '133',
    cumulativeAtomic: '133',
    feeAtomic: String(fee(133)),
    requests: Array.from({ length: 7 }, (_, i) => ({
      phase: i === 0 ? 'smoke' : i === 1 ? 'first' : 'repeat',
      sample: i || 1,
      requestId: id(i + 1),
      baseAtomic: String(i * 19),
      approvedAtomic: '19',
      cumulativeAtomic: String((i + 1) * 19),
      inputTokens: 100,
      outputTokens: 20,
    })),
  });
});

void test('an isolated buyer journal confirms the same pair once, and nonzero starting amounts require explicit pins', async (t) => {
  const run = await runner(t);
  const receipt = await pair(1, 19);
  const entry = { storedAt: 1, uploadedAt: null, receipt };
  const insert = line({ entry, evicted: [], rejectedWrites: 0 });
  const ack = line({
    entry: { ...entry, uploadedAt: 2 },
    evicted: [],
    rejectedWrites: 0,
  });
  const journal = snapshot() + insert + ack;
  const csv = header + row(1, 19);
  assert.ok(await run(journal, csv, [...pins, '19']));
  assert.equal(await run(journal, csv), null);
  assert.equal(
    await run(snapshot() + insert + insert, csv, [...pins, '19']),
    null,
  );
  assert.equal(
    await run(journal + 'partial-private-canary', csv, [...pins, '19']),
    null,
  );
  assert.equal(await run(journal, csv, [...pins, '19'], undefined, true), null);
});

void test('missing, unsigned, corrupted, duplicate and extra evidence or substituted pins fail without content', async (t) => {
  const run = await runner(t);
  const good = await pair(1, 0);
  const valid = snapshot(good);
  assert.ok(await run(valid));
  const legacy = line({
    schemaVersion: 1,
    role: P2P_ROLES.BUYER,
    nodeId: buyer.nodeId,
    entries: [{ storedAt: 1, receipt: good }],
  });
  assert.ok(await run(legacy));
  for (const text of [
    snapshot(),
    snapshot({ seller: good.seller }),
    snapshot(good, good),
    snapshot(good, await pair(2, 19)),
    snapshot({
      ...good,
      seller: { ...good.seller, signature: '0'.repeat(128) },
    }),
    snapshot({ ...good, buyer: { ...good.buyer, signature: '0'.repeat(128) } }),
    snapshot({ ...good, buyer: (await pair(2, 0)).buyer }),
    valid.replace('"rejectedWrites":0', '"rejectedWrites":1'),
    'private-canary\n',
  ])
    assert.equal(await run(text), null);
  for (const [i, value] of [
    '33'.repeat(32),
    '44'.repeat(32),
    good.seller.record.owner,
    'solana:other',
    channelId,
  ].entries()) {
    const alternate = pins.slice();
    alternate[i] = value;
    assert.equal(await run(valid, first, alternate), null);
  }
});

void test('valid signatures alone cannot override price, model, interval, outcome or independent buyer observations', async (t) => {
  const run = await runner(t);
  const changes: ((s: SellerReceiptV2, b: BuyerReceiptV2) => void)[] = [
    (s) => {
      s.outcome = RECEIPT_OUTCOMES.FAILED;
      s.code = FREE_EXECUTION_CODES.ENGINE;
      s.finishReason = null;
    },
    (s) => {
      s.metering = CONTROL_METERING_MODES.DECLARED;
    },
    (s) => {
      s.streaming = false;
    },
    (s) => {
      s.engineKind = ENGINE_KINDS.OLLAMA;
    },
    (s) => {
      s.selection.modelId = 'unrelated';
    },
    (s) => {
      s.pricing.prices.inputAtomicPerMtok = '62401';
    },
    (s) => {
      s.pricing.prices.cachedInputAtomicPerMtok = '62400';
    },
    (s) => {
      s.usage.inputTokens++;
    },
    (_, b) => {
      b.observed.outputTokens = 21;
    },
    (_, b) => {
      b.observed.inputTokens = null;
    },
    (_, b) => {
      b.verdict = RECEIPT_VERDICTS.DISPUTED;
      b.disputed = [RECEIPT_DISPUTE_FIELDS.OUTPUT_TOKENS];
    },
    (s) => {
      s.feeAtomic = '0';
      s.amountAtomic = '18';
      s.channel.cumulativeAtomic = '18';
    },
  ];
  for (const change of changes)
    assert.equal(await run(snapshot(await pair(1, 0, change))), null);
});

void test('a duplicated base or request, mixed wallets and forged CSV rows fail closed', async (t) => {
  const run = await runner(t);
  const paid = await pair(1, 0);
  const two = first + row(2, 19);
  const second = await pair(2, 19);
  assert.ok(await run(snapshot(second, paid), two));
  for (const bad of [
    await pair(2, 0),
    await pair(2, 19, (s) => {
      s.owner = channelId;
    }),
    await pair(2, 19, (s) => {
      s.channel.payer = channelId;
    }),
    await pair(1, 19, (s) => {
      s.requestDigest = 'aa'.repeat(32);
    }),
  ])
    assert.equal(await run(snapshot(paid, bad), two), null);
  for (const csv of [
    first.trimEnd(),
    first.replace('40.00', '41.00'),
    first.replace('100,20', '100,129'),
    first.replace('23,500', '501,500'),
    first.replace('0,19,19', '0,20,20'),
    first.replace('1000000', '1'),
    header + row(1, 0, id(2)),
    header + row(1, 0, 'private-canary'),
  ])
    assert.equal(await run(snapshot(paid), csv), null);
});

void test('an upload marker cannot hide a second signed interval under the same request identifier', async (t) => {
  const run = await runner(t);
  const zero = await pair(1, 0);
  const repeated = await pair(1, 19, (s) => {
    s.requestDigest = 'aa'.repeat(32);
  });
  const update = line({
    entry: { receipt: repeated, storedAt: 1, uploadedAt: 2 },
    evicted: [],
    rejectedWrites: 0,
  });
  assert.equal(await run(snapshot(zero) + update, first + row(2, 19)), null);
});

void test('progress checks a fresh channel before allowing the operator to end a turn', async (t) => {
  const run = await runner(t);
  const [a, b] = await Promise.all([pair(1, 0), pair(2, 19)]);
  assert.deepEqual(await run(snapshot(b, a), '--progress'), {
    pairs: 2,
    cumulativeAtomic: '38',
    settlement: 'unverified',
  });
  assert.equal(await run(snapshot(b), '--progress'), null);
  assert.equal(await run(snapshot(a, await pair(3, 38)), '--progress'), null);
  assert.equal(await run(snapshot(a), '--progress', [...pins, '19']), null);
});
