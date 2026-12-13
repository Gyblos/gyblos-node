import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import test from 'node:test';

import { WALLET } from '@gyblos/desktop/wallet';

import { transformBrand } from '../../lab/tools/desktop-preview/brand-build';

const ui = new URL('../../apps/desktop/src/ui/', import.meta.url);
const source = (name: string) => readFile(new URL(name, ui), 'utf8');
const block = (text: string, name: string) =>
  new RegExp(`(?:const|export const) ${name} = \\{[\\s\\S]*?\\n\\}`).exec(
    text,
  )?.[0] ?? '';
const literals = (text: string) =>
  [...text.matchAll(/'([^'\n]*)'/g)]
    .map((match) => match[1] ?? '')
    .filter((item) => item.includes(' '));

const OLD_WORDS =
  /encrypted|backup|protected wallet|device approval|verif|unlock/i;
const SHORT_MESSAGE_WORDS = 12;

async function messages() {
  const flow = await source('WalletOnboardingFlow.tsx');
  const feedback = await source('backup-feedback.ts');
  const restore = await source('WalletRestore.tsx');
  return [
    ...literals(flow),
    ...literals(block(feedback, 'FEEDBACK')),
    ...literals(block(feedback, 'BACKUP_COPY')),
    ...literals(block(restore, 'restoreCopy')),
  ];
}

void test('onboarding messages from the shipped flow and restore use the new words', async () => {
  const texts = await messages();
  assert.ok(texts.length > 0);
  for (const text of texts) assert.doesNotMatch(text, OLD_WORDS, text);
});

void test('onboarding messages and password hints stay short', async () => {
  for (const text of await messages())
    assert.ok(text.split(/\s+/).length <= SHORT_MESSAGE_WORDS, text);
});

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

void test('the keyring hint names Linux and the reminder speaks of a checked file', async () => {
  const gate = await source('WalletOnboarding.tsx');
  assert.match(gate, /'On Linux, turn on GNOME Keyring or KWallet/);
  assert.match(gate, /No checked recovery file yet\./);
});

void test('the ready screen keeps a stable recovery refresh so Show private key can respond', async () => {
  const sourceText = await source('WalletBackup.tsx');
  const preview =
    transformBrand(sourceText, 'desktop/src/ui/WalletBackup.tsx', 'desktop') ??
    sourceText;
  assert.match(
    preview,
    /const refresh = useCallback\(\(\) => void run\(BACKUP_LOCATION_ACTION.READ\), \[run\]\)/,
  );
  assert.doesNotMatch(preview, /refresh: \(\) => void run/);
});

void test('wallet copy and hide use icon actions with inline confirmation and protected key copying', async () => {
  const render = async (name: string) =>
    transformBrand(await source(name), 'desktop/src/ui/' + name, 'desktop');
  const key = await render('PrivateKey.tsx');
  assert.ok(key);
  assert.ok(key.includes('<PreviewCopyIcon label="Copy private key"'));
  assert.ok(key.includes('label="Hide private key"'));
  assert.ok(key.includes('copyPrivateKey(secret)'));
  assert.ok(key.includes('if (event.repeat) event.preventDefault()'));
  assert.ok((await render('WalletOnboardingSteps.tsx'))?.includes('iconOnly'));
  assert.ok((await render('Form.tsx'))?.includes('iconOnly={iconOnly}'));
  const kit = await readFile(
    new URL(
      '../../lab/tools/desktop-preview/views/PreviewKit.tsx.preview',
      import.meta.url,
    ),
    'utf8',
  );
  assert.match(kit, /if \(iconOnly\) return <PreviewCopyIcon/);
  assert.match(kit, /className="sr-only" role="status"/);
});
