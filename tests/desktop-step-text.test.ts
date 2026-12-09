import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { test } from 'node:test';

void test('connection step text rules do not reach text inside a step menu', async () => {
  const css = (
    await readFile('apps/desktop/src/ui/desktop-design.css', 'utf8')
  ).replace(/\s+/g, ' ');
  assert.doesNotMatch(css, /\.preview-steps (strong|small)[ ,{)]/);
  assert.match(
    css,
    /\.desktop-frame \.preview-steps li > div > small, \.desktop-frame \.preview-steps \.ui-field > small \{ margin-top: -8px;/,
  );
  assert.match(
    css,
    /:is\( \.preview-steps li > div > small, \.preview-steps \.ui-field > small,/,
  );
  assert.doesNotMatch(
    await readFile('lab/tools/desktop-preview/preview.css', 'utf8'),
    /dropdown-copy small/,
  );
});
