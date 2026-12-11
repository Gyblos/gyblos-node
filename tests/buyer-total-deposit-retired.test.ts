import assert from 'node:assert/strict';
import { rm, writeFile } from 'node:fs/promises';
import test from 'node:test';

import {
  buyerConfigPaths,
  loadBuyerSelectionConfig,
} from '@gyblos/buyer/buyer-config-file';
import { BUYER_SELECTION_CODES } from '@gyblos/buyer/constants';
import { FILE_MODES } from '@gyblos/config';
import { parseBuyerRoutingPolicy } from '@gyblos/core/buyer-routing';
import { serializeBuyerConfigDocument } from '@gyblos/node/buyer-config-serialize';
import { parseBuyerConfigToml } from '@gyblos/node/buyer-config-toml';
import { buildBuyerInit } from '@gyblos/node/buyer-init';
import { BUYER_CONFIG_TOML_CODES } from '@gyblos/node/buyer-init-constants';
import { parseBuyerSessionPolicy } from '@gyblos/node/session-policy';

import { routeReach } from '../packages/buyer/src/free-context';
import {
  legacyDocument,
  legacyHome,
  promoCode,
} from './support/buyer-config-fixtures';
import { answers } from './support/buyer-init';

function withTotal() {
  const text = serializeBuyerConfigDocument(buildBuyerInit(answers())).replace(
    'lifetime_ms',
    'total_deposit_usdc = "2"\nlifetime_ms',
  );
  assert.match(text, /total_deposit_usdc = "2"/);
  return text;
}

void test('a config.toml that still sets total_deposit_usdc is refused with its own code', async (t) => {
  assert.throws(() => parseBuyerConfigToml(withTotal()), {
    name: 'BuyerConfigTomlError',
    code: BUYER_CONFIG_TOML_CODES.TOTAL_DEPOSIT_RETIRED,
  });
  const fixture = await legacyHome();
  t.after(() => rm(fixture.directory, { recursive: true, force: true }));
  await writeFile(buyerConfigPaths(fixture.environment).config, withTotal(), {
    mode: FILE_MODES.privateFile,
  });
  await assert.rejects(loadBuyerSelectionConfig(fixture.environment), {
    code: BUYER_SELECTION_CODES.TOTAL_DEPOSIT_RETIRED,
  });
});

void test('an older selection.json with a shared total is refused, not migrated', async (t) => {
  const base = buildBuyerInit(answers());
  const fixture = await legacyHome();
  t.after(() => rm(fixture.directory, { recursive: true, force: true }));
  const doc = legacyDocument(
    base,
    {
      depositAtomic: base.session.depositAtomic,
      lifetimeMs: base.session.lifetimeMs,
      totalDepositAtomic: '2000000',
    },
    await promoCode(),
  );
  await writeFile(
    buyerConfigPaths(fixture.environment).legacy,
    JSON.stringify(doc),
    { mode: FILE_MODES.privateFile },
  );
  await assert.rejects(loadBuyerSelectionConfig(fixture.environment), {
    code: BUYER_SELECTION_CODES.TOTAL_DEPOSIT_RETIRED,
  });
});

void test('the session policy no longer accepts a shared total', () => {
  assert.throws(() =>
    parseBuyerSessionPolicy({
      depositAtomic: '10000',
      lifetimeMs: 3600000,
      totalDepositAtomic: '20000',
    }),
  );
});

void test('every paid buyer routes across sellers: busy reroute may replace a pin and open discovery needs paid_auto', () => {
  const discovery = { baseUrl: 'https://index.test', maxPages: 1 };
  const session = parseBuyerSessionPolicy({
    depositAtomic: '1000000',
    lifetimeMs: 3_600_000,
  });
  const reroute = parseBuyerRoutingPolicy({
    onBusy: 'reroute',
    allowPinnedFallback: true,
  });
  assert.deepEqual(routeReach({ session, routing: reroute }), {
    open: false,
    fallback: reroute,
  });
  assert.deepEqual(
    routeReach({ discovery: { ...discovery, open: true }, session }),
    { open: false, fallback: undefined },
  );
  assert.deepEqual(
    routeReach({
      discovery: { ...discovery, open: true, paidAuto: true },
      session,
    }),
    { open: true, fallback: undefined },
  );
  assert.deepEqual(
    routeReach({ discovery: { ...discovery, open: true }, routing: reroute }),
    { open: true, fallback: undefined },
  );
});
