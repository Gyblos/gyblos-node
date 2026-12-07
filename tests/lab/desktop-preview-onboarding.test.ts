import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import test from 'node:test';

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
