import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import test from 'node:test';

import { WALLET } from '@gyblos/desktop/wallet';

void test('the onboarding guide link points at the wallet setup section of the docs', async () => {
  const guide = new URL(WALLET.GUIDE_URL);
  assert.equal(guide.origin, 'https://docs.gyblos.com');
  const [, locale, ...slug] = guide.pathname.split('/');
  assert.equal(locale, 'en');
  const page = await readFile(
    new URL(
      `../../apps/docs/content/docs/${slug.join('/')}.mdx`,
      import.meta.url,
    ),
    'utf8',
  );
  assert.match(page, new RegExp(`^## .+ \\[${guide.hash}\\]$`, 'm'));
});
