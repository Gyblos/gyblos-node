import assert from 'node:assert/strict';
import { readFile, rm, writeFile } from 'node:fs/promises';
import { test, type TestContext } from 'node:test';

import {
  buyerConfigPaths,
  loadBuyerSelectionConfig,
} from '@gyblos/buyer/buyer-config-file';
import { BUYER_SELECTION_CODES } from '@gyblos/buyer/constants';
import { parseBuyerSelectionConfig } from '@gyblos/buyer/selection-config';
import { FILE_MODES } from '@gyblos/config';
import { serializeBuyerConfigDocument } from '@gyblos/node/buyer-config-serialize';
import {
  BuyerConfigTomlError,
  parseBuyerConfigToml,
} from '@gyblos/node/buyer-config-toml';
import { buildBuyerInit } from '@gyblos/node/buyer-init';

import { legacyHome } from './support/buyer-config-fixtures';
import { answers } from './support/buyer-init';

const origin = 'https://seller.example.com';
const https = { GYBLOS_BUYER_TRANSPORT: 'https' };
const iroh = { GYBLOS_BUYER_TRANSPORT: 'iroh' };
const invalid = { code: BUYER_SELECTION_CODES.INVALID };
const base = buildBuyerInit(answers());
const seller = base.sellers[0]!;
const web = { ...seller, relayUrl: null, httpsOrigin: origin };
const direct = '192.0.2.7:5555';

async function fixture(t: TestContext) {
  const { environment, directory } = await legacyHome();
  t.after(() => rm(directory, { recursive: true, force: true }));
  const { config } = buyerConfigPaths(environment);
  return {
    load: (settings: Record<string, string | undefined> = {}) =>
      loadBuyerSelectionConfig({ ...environment, ...settings }),
    async write(value: unknown) {
      const data = serializeBuyerConfigDocument(value);
      await writeFile(config, data, { mode: FILE_MODES.privateFile });
      return data;
    },
    read: () => readFile(config, 'utf8'),
  };
}

void test('each HTTPS seller keeps its canonical origin and can omit direct_addresses in TOML', () => {
  const config = { ...base, sellers: [web] };
  const text = serializeBuyerConfigDocument(config);
  assert.match(text, /https_origin = "https:\/\/seller\.example\.com"/);
  assert.doesNotMatch(text, /relay_url/);
  for (const value of [
    text.replace(/^direct_addresses = .*\n/m, ''),
    text
      .replace(/^direct_addresses = .*\n/m, '')
      .replace('[[sellers]]', '[[sellers]]\ndirect_addresses = []'),
  ]) {
    const parsed = parseBuyerConfigToml(value);
    assert.deepEqual(parsed, config);
    assert.deepEqual(parseBuyerSelectionConfig(parsed).sellers, [web]);
    assert.deepEqual(
      parseBuyerConfigToml(serializeBuyerConfigDocument(parsed)),
      parsed,
    );
  }
  const legacy = serializeBuyerConfigDocument(base);
  assert.throws(
    () => parseBuyerConfigToml(legacy.replace(/^direct_addresses = .*\n/m, '')),
    BuyerConfigTomlError,
  );
});

void test('a minimal HTTPS pin has one canonical shape with or without explicit empty native fields', () => {
  const minimal = {
    owner: seller.owner,
    nodeId: seller.nodeId,
    manualTrust: seller.manualTrust,
    httpsOrigin: origin,
  };
  const document = { ...base, sellers: [minimal] };
  assert.deepEqual(parseBuyerSelectionConfig(document).sellers, [web]);
  assert.deepEqual(
    parseBuyerConfigToml(serializeBuyerConfigDocument(document)).sellers,
    [web],
  );
});

void test('HTTPS with relay, direct or explicitly default Iroh routes round trips as a dual seller', () => {
  for (const fields of [
    { relayUrl: seller.relayUrl },
    { directAddresses: [direct] },
    { irohAvailable: true },
  ]) {
    const declared = { ...web, ...fields };
    const dual = { ...declared, irohAvailable: true };
    const doc = { ...base, sellers: [declared] };
    const text = serializeBuyerConfigDocument(doc);
    assert.match(text, /https_origin = "https:\/\/seller\.example\.com"/);
    if ('irohAvailable' in fields) assert.match(text, /iroh_available = true/);
    const parsed = parseBuyerConfigToml(text);
    assert.deepEqual(parsed.sellers, [dual]);
    assert.deepEqual(parseBuyerSelectionConfig(doc).sellers, [dual]);
    assert.equal(serializeBuyerConfigDocument(parsed), text);
    assert.deepEqual(parseBuyerSelectionConfig(parsed).sellers, [dual]);
  }
});

void test('malformed static origins fail closed at every boundary without revealing credentials', () => {
  const text = serializeBuyerConfigDocument(base);
  for (const httpsOrigin of [
    'https://seller.example.com/',
    'http://seller.example.com',
    'https://buyer:canary@seller.example.com',
    'https://127.0.0.1',
    'https://seller.local',
    'https://seller.example.com:9443',
    'https://seller.example.com?key=canary',
    '',
    123,
  ]) {
    const raw = text.replace(
      '[[sellers]]',
      '[[sellers]]\nhttps_origin = ' + JSON.stringify(httpsOrigin),
    );
    const config = { ...base, sellers: [{ ...web, httpsOrigin }] };
    const malformed = (error: unknown) =>
      error instanceof BuyerConfigTomlError &&
      !error.message.includes('canary');
    assert.throws(() => parseBuyerConfigToml(raw), malformed);
    assert.throws(() => parseBuyerSelectionConfig(config), invalid);
    assert.throws(() => serializeBuyerConfigDocument(config), malformed);
  }
});

void test('an explicit dual marker is true only and requires a signed-route origin', () => {
  for (const entry of [
    { ...seller, irohAvailable: true },
    { ...web, irohAvailable: false },
    { ...web, irohAvailable: 'true' },
  ]) {
    const config = { ...base, sellers: [entry] };
    assert.throws(() => parseBuyerSelectionConfig(config), invalid);
    assert.throws(
      () => serializeBuyerConfigDocument(config),
      BuyerConfigTomlError,
    );
  }
  const raw = serializeBuyerConfigDocument(base).replace(
    '[[sellers]]',
    '[[sellers]]\niroh_available = true',
  );
  assert.throws(() => parseBuyerConfigToml(raw), BuyerConfigTomlError);
});

void test('automatic mode accepts mixed vendors and leaves legacy configuration and static choices intact', async (t) => {
  const f = await fixture(t);
  const legacy = parseBuyerSelectionConfig(base);
  await f.write(base);
  assert.deepEqual(await f.load(), legacy);
  const mixed = {
    ...base,
    sellers: [web, { ...seller, nodeId: 'cd'.repeat(32) }],
  };
  const original = await f.write(mixed);
  assert.deepEqual((await f.load())?.sellers, mixed.sellers);
  const active = await f.load(https);
  assert.deepEqual(active?.sellers, mixed.sellers);
  assert.equal(active?.discovery?.transport, 'https');
  assert.deepEqual(
    parseBuyerConfigToml(serializeBuyerConfigDocument(active)).sellers,
    mixed.sellers,
  );
  assert.equal(await f.read(), original);
  await assert.rejects(f.load(iroh), invalid);
  await assert.rejects(f.load({ GYBLOS_BUYER_RELAY_ONLY: '1' }), invalid);
  await f.write({ ...mixed, discovery: undefined });
  assert.deepEqual((await f.load())?.sellers, mixed.sellers);
  await assert.rejects(f.load(https), invalid);
});

void test('a static HTTPS-only pin works without the index and forced modes preserve both paths of a dual pin', async (t) => {
  const f = await fixture(t);
  await f.write({ ...base, sellers: [web], discovery: undefined });
  assert.deepEqual((await f.load())?.sellers, [web]);
  assert.deepEqual((await f.load(https))?.sellers, [web]);
  await assert.rejects(f.load(iroh), invalid);
  const dual = {
    ...seller,
    httpsOrigin: origin,
    directAddresses: [direct],
    irohAvailable: true,
  };
  const text = await f.write({
    ...base,
    sellers: [dual],
    discovery: undefined,
  });
  for (const settings of [{}, iroh, https, { GYBLOS_BUYER_RELAY_ONLY: '1' }]) {
    const active = await f.load(settings);
    assert.deepEqual(active?.sellers, [dual]);
    assert.deepEqual(
      parseBuyerConfigToml(serializeBuyerConfigDocument(active)).sellers,
      [dual],
    );
    assert.equal(await f.read(), text);
  }
});

void test('open discovery receives forced runtime transport and never persists it in TOML', async (t) => {
  const f = await fixture(t);
  const original = await f.write({
    ...base,
    sellers: [],
    discovery: { ...base.discovery, open: true },
  });
  for (const settings of [iroh, https, { GYBLOS_BUYER_TRANSPORT: 'auto' }]) {
    const active = await f.load(settings);
    assert.equal(active?.discovery?.transport, settings.GYBLOS_BUYER_TRANSPORT);
    assert.doesNotMatch(
      serializeBuyerConfigDocument(active),
      /^transport\s*=/m,
    );
  }
  assert.equal(
    (await f.load({ GYBLOS_BUYER_RELAY_ONLY: '1' }))?.discovery?.transport,
    'iroh',
  );
  await assert.rejects(f.load({ GYBLOS_BUYER_TRANSPORT: 'bad' }), invalid);
  await assert.rejects(
    f.load({ ...https, GYBLOS_BUYER_RELAY_ONLY: '1' }),
    invalid,
  );
  assert.throws(
    () =>
      parseBuyerConfigToml(
        original.replace('[discovery]', '[discovery]\ntransport = "https"'),
      ),
    BuyerConfigTomlError,
  );
  assert.equal(await f.read(), original);
});

void test('forcing HTTPS never authorizes a new origin for a native manual trust pin', async (t) => {
  const f = await fixture(t);
  for (const pin of [
    seller,
    { ...seller, relayUrl: null },
    { ...seller, directAddresses: [direct] },
  ]) {
    const manual = { ...pin, manualTrust: true };
    await f.write({ ...base, sellers: [manual] });
    assert.deepEqual((await f.load())?.sellers, [manual]);
    await assert.rejects(f.load(https), invalid);
  }
  const explicit = { ...web, manualTrust: true };
  await f.write({ ...base, sellers: [explicit] });
  assert.deepEqual((await f.load(https))?.sellers, [explicit]);
});
