import assert from 'node:assert/strict';
import { readdir, readFile } from 'node:fs/promises';
import { test } from 'node:test';

import {
  CATALOG_SORT,
  catalogGroups,
  EVERY_MODEL,
} from '@gyblos/desktop/catalog-filters';
import type { CatalogModel } from '@gyblos/desktop/model-types';
import { MODEL_SOURCE } from '@gyblos/desktop/ui-constants';

const ui = 'apps/desktop/src/ui/';
const source = async (name: string) =>
  (await readFile(ui + name, 'utf8')).replace(/\s+/g, ' ');

const offer = (
  id: string,
  input: number,
  extra: Partial<CatalogModel> = {},
): CatalogModel => ({
  id,
  name: 'qwen3-32b',
  family: 'Seller ' + id,
  seller: id,
  context: '',
  contextTokens: 32_768,
  category: 'Everyday',
  providers: 1,
  input,
  output: input * 2,
  free: input === 0,
  source: MODEL_SOURCE.ANNOUNCED,
  ...extra,
});

void test('the app draws no window buttons of its own, because macOS already shows the real ones', async () => {
  const sheets = (await readdir(ui)).filter((name) => name.endsWith('.css'));
  assert.ok(sheets.length > 0);
  for (const name of sheets) {
    const css = await source(name);
    assert.doesNotMatch(css, /native-controls-space::(?:before|after)/, name);
    assert.doesNotMatch(css, /data-fullscreen/, name);
  }
});

void test('quick actions choose only free offers and show the lowest price of a paid model', async () => {
  const { quickModels } = await import('@gyblos/desktop/quick-actions');
  const paid = quickModels([offer('dear', 9), offer('cheap', 1)]);
  assert.deepEqual(
    paid.map(({ id, detail, free }) => [id, detail, free]),
    [['qwen3-32b', 'From $1.00 / $2.00', undefined]],
  );
  const mixed = quickModels([offer('dear', 9), offer('gift', 0)]);
  assert.equal(mixed[0]?.free?.id, 'gift');
  assert.equal(mixed[0]?.detail, 'Free and paid');
});

void test('the seller dialog of a model offers only the sellers that pass the filters', async () => {
  const { sellerOffers } = await import('@gyblos/desktop/catalog-filters');
  const models = [
    offer('small', 1, { contextTokens: 8192 }),
    offer('large', 9, { contextTokens: 131_072 }),
  ];
  const groups = catalogGroups(
    models,
    { ...EVERY_MODEL, context: '131K+', sort: CATALOG_SORT.OFFERS },
    new Set(),
  );
  assert.deepEqual(
    sellerOffers(groups, models, 'qwen3-32b').map(({ id }) => id),
    ['large'],
  );
  assert.deepEqual(
    sellerOffers([], models, 'qwen3-32b').map(({ id }) => id),
    ['small', 'large'],
  );
});

void test('usage without its chat counts under the model that answered', async () => {
  const { chatUsage } = await import('@gyblos/desktop/chat-usage');
  const policy = { model: 'configured-model' };
  const record = {
    id: 'request',
    sessionId: 'session',
    at: 1,
    chargeAtomic: '6',
    policy,
  };
  const models = (records: readonly object[]) =>
    chatUsage(
      [],
      { state: { summary: { available: true, records } } } as never,
      () => {},
    ).map(({ model }) => model);
  assert.deepEqual(
    models([{ ...record, selectedModel: 'answering-model' }, record]),
    ['answering-model', 'configured-model'],
  );
});

void test('the model menu finds a model by its seller', async () => {
  const { groupMatches, menuGroups } =
    await import('@gyblos/desktop/model-menu-groups');
  const rows = [offer('4b91…1f32', 1), offer('77aa…0c0c', 2)];
  const group = menuGroups(rows, rows[0]!, [])[0]!;
  assert.equal(groupMatches(group, '77aa'), true);
  assert.equal(groupMatches(group, 'QWEN3 32B'), true);
  assert.equal(groupMatches(group, 'gemma'), false);
});

void test('Enter in the model search opens the highlighted row, not the first one', async (t) => {
  const { moveMenuFocus } = await import('@gyblos/desktop/menu-keyboard');
  class Field {}
  const original = Object.getOwnPropertyDescriptor(
    globalThis,
    'HTMLInputElement',
  );
  Object.defineProperty(globalThis, 'HTMLInputElement', {
    configurable: true,
    value: Field,
  });
  t.after(() => {
    if (original)
      Object.defineProperty(globalThis, 'HTMLInputElement', original);
    else Reflect.deleteProperty(globalThis, 'HTMLInputElement');
  });
  const press = (highlighted: boolean) => {
    const clicked: string[] = [];
    const row = (name: string) => ({ click: () => clicked.push(name) });
    moveMenuFocus({
      target: new Field(),
      key: 'Enter',
      nativeEvent: { isComposing: false },
      preventDefault: () => {},
      currentTarget: {
        querySelector: (selector: string) =>
          selector.includes('[data-active]')
            ? highlighted
              ? row('highlighted')
              : null
            : row('first'),
      },
    } as never);
    return clicked;
  };
  assert.deepEqual(press(true), ['highlighted']);
  assert.deepEqual(press(false), ['first']);
});

void test('the wallet address keeps its copy button as an icon', async () => {
  assert.match(
    await source('Form.tsx'),
    /<CopyAction [^>]*iconOnly=\{iconOnly\}/,
  );
});
