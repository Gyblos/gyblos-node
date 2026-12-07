import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

import { ONBOARDING_STAGE } from '@gyblos/desktop/onboarding-state';

import { PREVIEW_ONBOARDING } from '../../lab/tools/desktop-preview/constants';
import {
  previewOnboardingFlow,
  previewOnboardingStep,
} from '../../lab/tools/desktop-preview/onboarding-flow';

const views = new URL(
  '../../lab/tools/desktop-preview/views/',
  import.meta.url,
);
const CHECK = PREVIEW_ONBOARDING.FLOW_CHECK;
const AUTO = PREVIEW_ONBOARDING.FLOW_AUTO;

void test('onboarding proposal defaults to option A and reads option B from the flow query', () => {
  assert.equal(previewOnboardingFlow(''), CHECK);
  assert.equal(previewOnboardingFlow('?onboarding=new'), CHECK);
  assert.equal(previewOnboardingFlow('?onboarding=new&flow=a'), CHECK);
  assert.equal(previewOnboardingFlow('?onboarding=new&flow=b'), AUTO);
  assert.equal(previewOnboardingFlow('?flow=other'), CHECK);
});

void test('option A counts three steps with a separate file check', () => {
  const step = (stage: Parameters<typeof previewOnboardingStep>[1]) =>
    previewOnboardingStep(CHECK, stage);
  assert.deepEqual(step(ONBOARDING_STAGE.SETUP), { current: 1, total: 3 });
  assert.deepEqual(step(ONBOARDING_STAGE.LOADING), { current: 1, total: 3 });
  assert.deepEqual(step(ONBOARDING_STAGE.BACKUP), { current: 2, total: 3 });
  assert.deepEqual(step(ONBOARDING_STAGE.VERIFY), { current: 3, total: 3 });
  assert.equal(step(ONBOARDING_STAGE.DONE), null);
  assert.equal(step(ONBOARDING_STAGE.RESTORE), null);
});

void test('option B counts two steps and has no file check step', () => {
  const step = (stage: Parameters<typeof previewOnboardingStep>[1]) =>
    previewOnboardingStep(AUTO, stage);
  assert.deepEqual(step(ONBOARDING_STAGE.SETUP), { current: 1, total: 2 });
  assert.deepEqual(step(ONBOARDING_STAGE.BACKUP), { current: 2, total: 2 });
  assert.equal(step(ONBOARDING_STAGE.VERIFY), null);
  assert.equal(step(ONBOARDING_STAGE.DONE), null);
});

void test('onboarding proposal views stay in the preview and reuse shipped components', async () => {
  for (const name of [
    'WalletOnboarding.tsx.preview',
    'WalletOnboardingSteps.tsx.preview',
  ]) {
    const source = await readFile(new URL(name, views), 'utf8');
    assert.doesNotMatch(source, /<(button|input|select|pre)\b/, name);
    assert.match(source, /from '\.\/UI'/, name);
    assert.match(source, /from '\.\/Notice'/, name);
  }
});

const OLD_WORDS =
  /encrypted|backup|protected wallet|device approval|verif|unlock/i;
const desktop = fileURLToPath(new URL('../../apps/desktop/', import.meta.url));
const transformed = async (name: string) => {
  const { transformBrand } =
    await import('../../lab/tools/desktop-preview/brand-build');
  const file = fileURLToPath(
    new URL(`../../apps/desktop/src/ui/${name}`, import.meta.url),
  );
  const source = await readFile(file, 'utf8');
  return transformBrand(source, file, desktop) ?? source;
};
const literals = (source: string) =>
  [...source.matchAll(/'([^'\n]*)'/g)].map((match) => match[1] ?? '');

void test('onboarding messages from the shipped flow and restore use the new words', async () => {
  const flow = await transformed('WalletOnboardingFlow.tsx');
  const restore = await transformed('WalletRestore.tsx');
  const restoreCopy =
    /export const restoreCopy = \{[\s\S]*?\n\};/.exec(restore)?.[0] ?? '';
  assert.ok(restoreCopy);
  for (const text of [...literals(flow), ...literals(restoreCopy)].filter(
    (item) => item.includes(' '),
  ))
    assert.doesNotMatch(text, OLD_WORDS, text);
});

void test('option B reports a failed read-back only for a failed check', async () => {
  const flow = await transformed('WalletOnboardingFlow.tsx');
  const check =
    /async function saveAndCheck[\s\S]*?\n {2}\}\n/.exec(flow)?.[0] ?? '';
  assert.match(check, /checked === BACKUP_RESULT\.FAILED/);
  assert.match(check, /BACKUP_COPY\[checked\]/);
  assert.match(check, /saved === BACKUP_RESULT\.VERIFIED/);
});

const SHORT_MESSAGE_WORDS = 12;
void test('onboarding messages and password hints stay short', async () => {
  const flow = await transformed('WalletOnboardingFlow.tsx');
  const feedback = await transformed('backup-feedback.ts');
  const messages = [...literals(flow), ...literals(feedback)].filter((item) =>
    item.includes(' '),
  );
  assert.ok(messages.length > 0);
  for (const text of messages)
    assert.ok(text.split(/\s+/).length <= SHORT_MESSAGE_WORDS, text);
});

void test('the onboarding guide link points at the wallet setup section of the docs', async () => {
  const guide = new URL(PREVIEW_ONBOARDING.GUIDE_URL);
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
  const source = await readFile(
    new URL('WalletOnboarding.tsx.preview', views),
    'utf8',
  );
  assert.match(source, /'On Linux, turn on GNOME Keyring or KWallet/);
  assert.match(source, /No checked recovery file yet\./);
});
