import assert from 'node:assert/strict';
import { readFile, writeFile } from 'node:fs/promises';
import { test } from 'node:test';

import { BATCH_SESSION_DEFAULTS } from '@gyblos/config/batch-session';
import { batchGenerationScanPath } from '@gyblos/config/home-payments';
import {
  inspectBatchSession,
  renewBatchSession,
} from '@gyblos/payments-upto/batch-session';
import {
  SESSION_CODES,
  SESSION_STATES,
} from '@gyblos/protocol/payment-session';

import { sessionRig } from './support/batch-session';

async function openGeneration(uncertain = false, declined = false) {
  const rig = await sessionRig();
  try {
    await rig.open();
    await rig.serve(1, '40');
    if (uncertain || declined) await rig.buyer.begin(rig.request(2));
    if (declined)
      await rig.buyer.releaseDeclined!(
        rig.buyer.snapshot().channelId!,
        rig.request(2),
      );
    const previous = await readFile(rig.buyerOptions.paths.state, 'utf8');
    const channelId = rig.buyer.snapshot().channelId!;
    return {
      previous,
      options: {
        paths: rig.buyerOptions.paths,
        expectedChannelId: channelId,
        terms: {
          ...rig.terms,
          depositAtomic: '960',
          expiresAt: rig.terms.expiresAt + 1,
        },
        now: rig.now,
        observe: async () => assert.fail('a retired channel is not observed'),
        totalBudgetAtomic: '1000',
        retire: true,
      },
    };
  } finally {
    await rig.dispose();
  }
}

void test('a retired open generation counts its signed usage as spent and lets the buyer stay or switch sellers', async () => {
  for (const switchSeller of [false, true]) {
    const { previous, options } = await openGeneration();
    await assert.rejects(renewBatchSession({ ...options, retire: false }), {
      code: SESSION_CODES.UNVERIFIED,
    });
    await assert.rejects(
      renewBatchSession({
        ...options,
        terms: { ...options.terms, depositAtomic: '961' },
      }),
      { code: SESSION_CODES.LIMIT },
    );
    assert.equal(await readFile(options.paths.state, 'utf8'), previous);
    const terms = switchSeller
      ? {
          ...options.terms,
          sellerNodeId: 'ab'.repeat(32),
          owner: options.terms.authorizer,
          payTo: options.terms.authorizer,
        }
      : options.terms;
    await renewBatchSession({ ...options, terms, switchSeller });
    await renewBatchSession({ ...options, terms, switchSeller });
    const stored = await inspectBatchSession(options.paths);
    assert.deepEqual(stored?.terms, terms);
    assert.equal(stored?.snapshot.state, SESSION_STATES.OPENING);
    assert.equal(stored?.priorSpentAtomic, '40');
    const record = JSON.parse(await readFile(options.paths.state, 'utf8'));
    assert.deepEqual(record.history, [
      { ...JSON.parse(previous), retired: true },
    ]);
  }
});

void test('an uncertain request keeps its open generation from being retired', async () => {
  const { previous, options } = await openGeneration(true);
  await assert.rejects(renewBatchSession(options), {
    code: SESSION_CODES.UNVERIFIED,
  });
  assert.equal(await readFile(options.paths.state, 'utf8'), previous);
});

void test('a verified no-charge refusal does not keep its open generation from being retired', async () => {
  const { options } = await openGeneration(false, true);
  await renewBatchSession(options);
  const stored = await inspectBatchSession(options.paths);
  assert.equal(stored?.priorSpentAtomic, '40');
  assert.equal(stored?.snapshot.state, SESSION_STATES.OPENING);
});

async function withRetiredSeller(sellerNodeId?: string) {
  const { previous, options } = await openGeneration();
  const record = JSON.parse(previous);
  const retired = structuredClone(record);
  const channelId = record.terms.feePayer;
  retired.channelId = channelId;
  retired.opening.voucher.channelId = channelId;
  if (retired.voucher) retired.voucher.channelId = channelId;
  retired.retired = true;
  retired.terms = {
    ...record.terms,
    ...(sellerNodeId && { sellerNodeId }),
    expiresAt: record.terms.expiresAt - 1,
  };
  await writeFile(
    options.paths.state,
    JSON.stringify({ ...record, version: 3, history: [retired] }),
  );
  return { ...options, totalBudgetAtomic: '10000' };
}

void test('a funded generation of a seller that was already retired cannot be retired into another deposit for it', async () => {
  const options = await withRetiredSeller();
  const journal = await readFile(options.paths.state, 'utf8');
  await assert.rejects(renewBatchSession(options), {
    code: SESSION_CODES.LIMIT,
  });
  assert.equal(await readFile(options.paths.state, 'utf8'), journal);
});

void test('switching back to a retired seller is refused before any new channel', async () => {
  const other = 'ab'.repeat(32);
  const options = await withRetiredSeller(other);
  await assert.rejects(
    renewBatchSession({
      ...options,
      terms: { ...options.terms, sellerNodeId: other },
      switchSeller: true,
    }),
    { code: SESSION_CODES.LIMIT },
  );
});

void test('an unsettled retired generation reserves journal space for its withdrawal progress', async () => {
  const options = await withRetiredSeller();
  const journal = JSON.parse(await readFile(options.paths.state, 'utf8'));
  journal.pending.padding = '';
  const base = Buffer.byteLength(JSON.stringify(journal));
  journal.pending.padding = 'x'.repeat(
    BATCH_SESSION_DEFAULTS.stateBytes - 4096 - 128 - base,
  );
  await writeFile(options.paths.state, JSON.stringify(journal));
  assert.equal(
    (await inspectBatchSession(options.paths))?.renewalLimitReached,
    true,
  );
});

void test('the per-generation scan path stays empty when scanning is disabled', () => {
  assert.equal(
    batchGenerationScanPath({ directory: '/x', scan: '' }, 'abc'),
    '',
  );
  assert.equal(
    batchGenerationScanPath(
      { directory: '/x', scan: '/x/batch-scan-v1.json' },
      'abc',
    ),
    '/x/batch-scan-v1-abc.json',
  );
});

void test('retired history admits withdrawal recovery progress and rejects unrelated pending state', async () => {
  const options = await withRetiredSeller();
  const original = JSON.parse(await readFile(options.paths.state, 'utf8'));
  const recovering = structuredClone(original);
  recovering.history[0].state = SESSION_STATES.CLOSING;
  recovering.history[0].pending['gyblos:withdrawal:intent'] = '{}';
  await writeFile(options.paths.state, JSON.stringify(recovering));
  assert.ok(await inspectBatchSession(options.paths));
  const invalid = structuredClone(recovering);
  invalid.history[0].pending.unexpected = '00';
  await writeFile(options.paths.state, JSON.stringify(invalid));
  await assert.rejects(inspectBatchSession(options.paths), {
    code: SESSION_CODES.UNAVAILABLE,
  });
});
