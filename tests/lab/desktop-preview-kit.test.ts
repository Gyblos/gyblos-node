import assert from 'node:assert/strict';
import { readdir, readFile } from 'node:fs/promises';
import test from 'node:test';

const views = new URL(
  '../../lab/tools/desktop-preview/views/',
  import.meta.url,
);

void test('preview views take colors from theme variables and kit tones, not literals', async () => {
  for (const file of await readdir(views)) {
    if (!file.endsWith('.tsx.preview')) continue;
    const source = await readFile(new URL(file, views), 'utf8');
    assert.doesNotMatch(
      source,
      /['"`]#[0-9a-f]{3,8}['"`]|rgba?\(|hsla?\(|oklch\(/i,
      file,
    );
  }
});

void test('preview status tones map desktop payment statuses as DESIGN.md documents', async () => {
  const { statusTone } =
    await import('../../lab/tools/desktop-preview/status-tone');
  const expected = {
    'Payment captured': 'success',
    Confirmed: 'success',
    Active: 'success',
    'Session open': 'info',
    'Awaiting approval': 'info',
    'Capture unconfirmed': 'warning',
    'Response unconfirmed': 'warning',
    'Needs review': 'warning',
    'Paid limit reached': 'warning',
    Failed: 'danger',
    'Authorization voided': 'neutral',
    'Checkout cancelled': 'neutral',
    Revoked: 'neutral',
    Free: 'neutral',
  };
  for (const [status, tone] of Object.entries(expected))
    assert.equal(statusTone(status), tone, status);
});
