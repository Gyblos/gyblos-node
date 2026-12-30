import assert from 'node:assert/strict';
import { writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { test } from 'node:test';

import {
  daemonReady,
  installUnit,
  NOW,
  status,
  system,
  withHome,
} from './support/status-fixture';

const totals = {
  costPicoUsd: '2600000000',
  revenuePicoUsd: '3200000000',
  savingsPicoUsd: '900000000',
};
const latest = {
  costPicoUsd: '1300000000',
  revenuePicoUsd: '0',
  savingsPicoUsd: '-100000000',
};
const row = {
  day: Math.floor(NOW / 86_400_000),
  modelId: 'model-a',
  reported: 2,
  missing: 1,
  totals,
  latest,
};
const file = JSON.stringify({ version: 1, days: [row] });

void test('seller status separates estimated earnings from payment, including zero revenue and a loss on the latest request', () =>
  withHome(async (home) => {
    await daemonReady(home);
    await installUnit(home);
    assert.doesNotMatch(
      (await status(home, system(home))).stdout,
      /estimated earnings/,
    );
    await writeFile(join(home.seller, 'offer-earnings.json'), file, {
      mode: 0o600,
    });
    const shown = await status(home, system(home));
    assert.equal(shown.code, 0, shown.output);
    assert.match(shown.stdout, /before approval and settlement/);
    assert.match(
      shown.stdout,
      /estimated earnings\s+model-a.+7 UTC days.+2 reported.+1 missing/,
    );
    assert.match(
      shown.stdout,
      /cost 0\.0026.+revenue 0\.0032.+profit 0\.0006.+margin 18\.75%.+cache savings 0\.0009/,
    );
    assert.match(
      shown.stdout,
      /latest.+profit -0\.0013.+margin unavailable.+cache savings -0\.0001.+loss/,
    );
  }));

void test('seller status JSON returns exact private model estimates, omits empty history and signals unreadable files', () =>
  withHome(async (home) => {
    await daemonReady(home);
    await installUnit(home);
    const path = join(home.seller, 'offer-earnings.json');
    async function result() {
      const shown = await status(home, system(home), ['--json']);
      assert.equal(shown.code, 0, shown.output);
      assert.doesNotMatch(shown.stdout, /private-canary/);
      const parsed: unknown = JSON.parse(shown.stdout);
      assert.ok(parsed && typeof parsed === 'object' && 'data' in parsed);
      assert.ok(parsed.data && typeof parsed.data === 'object');
      return 'estimatedEarnings' in parsed.data
        ? parsed.data.estimatedEarnings
        : undefined;
    }
    assert.equal(await result(), undefined);
    await writeFile(path, file, { mode: 0o600 });
    assert.deepEqual(await result(), [
      {
        modelId: 'model-a',
        days: 7,
        reported: 2,
        missing: 1,
        totals: {
          ...totals,
          profitPicoUsd: '600000000',
          marginBps: '1875',
          loss: false,
        },
        latest: {
          ...latest,
          profitPicoUsd: '-1300000000',
          marginBps: null,
          loss: true,
        },
      },
    ]);
    await writeFile(path, 'private-canary');
    assert.equal(await result(), null);
    assert.match(
      (await status(home, system(home))).stdout,
      /estimated earnings\s+file unreadable/,
    );
  }));
