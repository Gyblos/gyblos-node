import assert from 'node:assert/strict';
import { rm, writeFile } from 'node:fs/promises';
import test from 'node:test';

import {
  buyerConfigPaths,
  loadBuyerSelectionConfig,
  readBuyerConfigDocument,
} from '@gyblos/buyer/buyer-config-file';
import { parseBuyerSelectionConfig } from '@gyblos/buyer/selection-config';
import { FILE_MODES } from '@gyblos/config';
import { BUYER_SESSION_DEFAULT_POLICY } from '@gyblos/config/batch-session';
import { buildBuyerInit } from '@gyblos/node/buyer-init';
import { CHANNEL_WHEN_EXHAUSTED } from '@gyblos/node/buyer-init-constants';

import {
  legacyDocument,
  legacyHome,
  promoCode,
} from './support/buyer-config-fixtures';
import { answers } from './support/buyer-init';

void test('legacy channel settings without a mode migrate to their effective exhausted-channel policy', async (t) => {
  const base = buildBuyerInit(answers());
  const terms = {
    depositAtomic: base.session.depositAtomic,
    lifetimeMs: base.session.lifetimeMs,
  };
  const channelId = '11111111111111111111111111111111';
  for (const [legacy, effective] of [
    [
      terms,
      {
        ...terms,
        whenExhausted: CHANNEL_WHEN_EXHAUSTED.CONTINUE,
        renewalBudgetAtomic: BUYER_SESSION_DEFAULT_POLICY.renewalBudgetAtomic,
      },
    ],
    [
      { ...terms, renewalBudgetAtomic: '3000000' },
      {
        ...terms,
        whenExhausted: CHANNEL_WHEN_EXHAUSTED.CONTINUE,
        renewalBudgetAtomic: '3000000',
      },
    ],
    [
      { ...terms, fundedChannelId: channelId },
      {
        ...terms,
        whenExhausted: CHANNEL_WHEN_EXHAUSTED.STOP,
        fundedChannelId: channelId,
      },
    ],
  ] as const)
    for (const repair of [false, true]) {
      const fixture = await legacyHome();
      t.after(() => rm(fixture.directory, { recursive: true, force: true }));
      const doc = legacyDocument(base, legacy, await promoCode());
      const paths = buyerConfigPaths(fixture.environment);
      await writeFile(paths.legacy, JSON.stringify(doc), {
        mode: FILE_MODES.privateFile,
      });
      const read = repair
        ? (await readBuyerConfigDocument(fixture.environment, {
            repairLegacy: (value) => value,
          }))!.value
        : await loadBuyerSelectionConfig(fixture.environment);
      assert.deepEqual(
        parseBuyerSelectionConfig(read).session,
        parseBuyerSelectionConfig({ ...doc, session: effective }).session,
      );
    }
});
