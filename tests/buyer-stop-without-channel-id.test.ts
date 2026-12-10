import assert from 'node:assert/strict';
import { rm, writeFile } from 'node:fs/promises';
import test from 'node:test';

import {
  buyerConfigPaths,
  loadBuyerSelectionConfig,
} from '@gyblos/buyer/buyer-config-file';
import { BUYER_SELECTION_CODES } from '@gyblos/buyer/constants';
import { FILE_MODES } from '@gyblos/config';
import { serializeBuyerConfigDocument } from '@gyblos/node/buyer-config-serialize';
import { parseBuyerConfigToml } from '@gyblos/node/buyer-config-toml';
import { buildBuyerInit } from '@gyblos/node/buyer-init';
import {
  BUYER_CONFIG_TOML_CODES,
  CHANNEL_WHEN_EXHAUSTED,
} from '@gyblos/node/buyer-init-constants';
import { parseBuyerSessionPolicy } from '@gyblos/node/session-policy';

import {
  legacyDocument,
  legacyHome,
  promoCode,
} from './support/buyer-config-fixtures';
import { answers, owner } from './support/buyer-init';

function stopText(extra = '') {
  const text = serializeBuyerConfigDocument(buildBuyerInit(answers()))
    .replace(/^continue_budget_usdc.*\n/m, '')
    .replace(
      /^when_exhausted.*\n/m,
      `when_exhausted = "stop"\n${extra ? `${extra}\n` : ''}`,
    );
  assert.match(text, /when_exhausted = "stop"/);
  return text;
}

void test('stop mode is stored without a channel id and round-trips', () => {
  const doc = parseBuyerConfigToml(stopText());
  const session = doc.session as Record<string, unknown>;
  assert.equal(session.whenExhausted, CHANNEL_WHEN_EXHAUSTED.STOP);
  assert.equal(Object.hasOwn(session, 'fundedChannelId'), false);
  assert.equal(
    parseBuyerSessionPolicy(session).whenExhausted,
    CHANNEL_WHEN_EXHAUSTED.STOP,
  );
  const text = serializeBuyerConfigDocument(doc);
  assert.doesNotMatch(text, /channel_id/);
  assert.deepEqual(parseBuyerConfigToml(text), doc);
});

void test('a config that still names channel_id is refused with its own code', async (t) => {
  for (const text of [
    stopText(`channel_id = "${owner}"`),
    serializeBuyerConfigDocument(buildBuyerInit(answers())).replace(
      'lifetime_ms',
      `channel_id = "${owner}"\nlifetime_ms`,
    ),
  ])
    assert.throws(() => parseBuyerConfigToml(text), {
      name: 'BuyerConfigTomlError',
      code: BUYER_CONFIG_TOML_CODES.CHANNEL_ID_RETIRED,
    });
  const fixture = await legacyHome();
  t.after(() => rm(fixture.directory, { recursive: true, force: true }));
  const paths = buyerConfigPaths(fixture.environment);
  await writeFile(paths.config, stopText(`channel_id = "${owner}"`), {
    mode: FILE_MODES.privateFile,
  });
  await assert.rejects(loadBuyerSelectionConfig(fixture.environment), {
    code: BUYER_SELECTION_CODES.CHANNEL_ID_RETIRED,
  });
});

void test('an older selection.json that pins a channel is refused, not migrated', async (t) => {
  const base = buildBuyerInit(answers());
  const fixture = await legacyHome();
  t.after(() => rm(fixture.directory, { recursive: true, force: true }));
  const paths = buyerConfigPaths(fixture.environment);
  const doc = legacyDocument(
    base,
    {
      depositAtomic: base.session.depositAtomic,
      lifetimeMs: base.session.lifetimeMs,
      fundedChannelId: owner,
    },
    await promoCode(),
  );
  await writeFile(paths.legacy, JSON.stringify(doc), {
    mode: FILE_MODES.privateFile,
  });
  await assert.rejects(loadBuyerSelectionConfig(fixture.environment), {
    code: BUYER_SELECTION_CODES.CHANNEL_ID_RETIRED,
  });
});
