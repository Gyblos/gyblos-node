import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import test from 'node:test';

import { transformBrand } from '../../lab/tools/desktop-preview/brand-build';
import {
  PREVIEW_FAILURE,
  previewPaidModelsOn,
} from '../../lab/tools/desktop-preview/constants';
import {
  exampleApiRequests,
  exampleKeys,
} from '../../lab/tools/desktop-preview/example-keys';
import { previewContinueAtomic } from '../../lab/tools/desktop-preview/funding';
import { modal } from '../../lab/tools/desktop-preview/modal-build';
import { previewStyles } from '../support/desktop-preview-styles';

const root = new URL('../../', import.meta.url);
const read = (path: string) => readFile(new URL(path, root), 'utf8');
const view = (name: string) =>
  read('lab/tools/desktop-preview/views/' + name + '.tsx.preview');
const shipped = async (name: string) => {
  const path = 'apps/desktop/src/ui/' + name + '.tsx';
  return (
    transformBrand(
      await read(path),
      '/repo/apps/desktop/src/ui/' + name + '.tsx',
      '/repo/apps/desktop',
    ) ?? ''
  );
};

void test('paid models start on and stay reviewable while off', async () => {
  assert.equal(previewPaidModelsOn(new URLSearchParams()), true);
  assert.equal(previewPaidModelsOn(new URLSearchParams('paid=session')), true);
  assert.equal(previewPaidModelsOn(new URLSearchParams('paid=off')), false);
  assert.match(await view('Payments'), /previewPaidModelsOn\(/);
});

void test('the continue limit starts unset, except where a review needs one reached', () => {
  const limit = (query: Record<string, string>) =>
    previewContinueAtomic(new URLSearchParams(query));
  assert.equal(limit({}), null);
  assert.equal(limit({ continue: '12' }), '12000000');
  assert.equal(limit({ continue: 'text' }), null);
  assert.equal(limit({ review: PREVIEW_FAILURE.CONTINUE_LIMIT }), '5000000');
});

void test('example API requests add up to what each example key spent', () => {
  const now = Date.now();
  const requests = exampleApiRequests(now);
  assert.ok(requests.length > 0);
  assert.ok(requests.every((request) => request.at < now));
  for (const key of exampleKeys(false)) {
    const spent = requests
      .filter((request) => request.keyId === key.id)
      .reduce((sum, request) => sum + BigInt(request.chargeAtomic), 0n);
    assert.equal(String(spent), key.spentAtomic, key.name);
  }
});

void test('Usage and Payment history list the example API requests', async () => {
  for (const name of ['ActivitySessions', 'SpendingHistory'])
    assert.match(await view(name), /usePreviewApiRequests\(\)/, name);
});

void test('the model dialog and the welcome credit list show the lab mark beside each model', async () => {
  assert.match(
    modal(
      await read('apps/desktop/src/ui/Modal.tsx'),
      '/repo/apps/desktop/src/ui/Modal.tsx',
      '/repo/apps/desktop',
    ),
    /\{lead\}\s*\{title\}/,
  );
  assert.match(
    await view('ModelRow'),
    /<Modal title=\{model\.name\} lead=\{<ModelMark /,
  );
  assert.match(
    await shipped('WelcomeCredit'),
    /<ModelMark family=\{modelFamily\(model\)\} name=\{model\} \/>/,
  );
});

void test('each payment channel amount has a label tied to its field', async () => {
  const settings = await view('Settings');
  for (const id of ['channel-deposit', 'continue-limit', 'max-channels']) {
    assert.match(settings, new RegExp(`<label htmlFor="${id}"`), id);
    assert.match(settings, new RegExp(`id="${id}"`), id);
  }
});

void test('the short wallet turn names what it copies', async () => {
  assert.match(
    await view('PreviewKit'),
    /<PreviewCopyButton label="Copy wallet address" text="Copy wallet address"/,
  );
});

void test('the composer shows a limit only when one is set', async () => {
  assert.match(
    await shipped('ComposerFunding'),
    /const capped =\s+matchingBudget &&\s+window\.previewAccountBudget\.current\(\)\.limited &&/,
  );
});

void test('menus are placed by their full width, not by the width of the opening scale', async () => {
  assert.match(await shipped('Dropdown'), /const width = menu\.offsetWidth;/);
});

void test('the lit theme icon keeps contrast over the accent', async () => {
  assert.match(
    await previewStyles(),
    /\.theme-switch\[aria-checked='false'\]\s*> svg:first-of-type/,
  );
});
