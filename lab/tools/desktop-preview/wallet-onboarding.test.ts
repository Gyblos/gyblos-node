import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, before, test } from 'node:test';

import { DESKTOP } from '@gyblos/desktop/window-chrome';

import { buildPreview } from './build';
import { PREVIEW_ONBOARDING } from './constants';
import { probePreview } from './probe-preview';

let root = '';
let dist = '';
before(async () => {
  root = await mkdtemp(join(tmpdir(), 'gyblos-onboarding-'));
  dist = await buildPreview(join(root, 'dist'));
});
after(async () => {
  if (root) await rm(root, { recursive: true, force: true });
});

const OLD_WORDS =
  /encrypted|backup|protected wallet|device approval|verif|unlock/i;

interface Snapshot {
  title: string;
  step: string;
  text: string;
  buttons: string[];
  whyBeforeField: boolean;
}
async function walk(flow: string, extra: Record<string, string> = {}) {
  const source = await readFile(
    new URL('./check-wallet-onboarding.ts', import.meta.url),
    'utf8',
  );
  const result = await probePreview({
    root,
    dist,
    source,
    invoke: `walkOnboarding(${JSON.stringify(flow === PREVIEW_ONBOARDING.FLOW_CHECK)}, 99)`,
    params: {
      [PREVIEW_ONBOARDING.QUERY]: PREVIEW_ONBOARDING.NEW,
      [PREVIEW_ONBOARDING.FLOW_QUERY]: flow,
      ...extra,
    },
    width: DESKTOP.MIN_WIDTH,
  });
  assert.equal(result.error, undefined);
  assert.ok(result.passed);
  const parsed: unknown = JSON.parse(
    result.passed.replaceAll('&quot;', '"').replaceAll('&amp;', '&'),
  );
  assert.ok(Array.isArray(parsed));
  return parsed.map((item: Snapshot) => item);
}

void test('option A walks three counted steps and explains the check before asking for the password', async () => {
  const steps = await walk(PREVIEW_ONBOARDING.FLOW_CHECK);
  assert.deepEqual(
    steps.map((item) => [item.title, item.step]),
    [
      ['Set up your wallet', 'Step 1 of 3'],
      ['Save your recovery file', 'Step 2 of 3'],
      ['Check your recovery file', 'Step 3 of 3'],
      ['Your wallet is ready', ''],
    ],
  );
  assert.equal(steps[2]?.whyBeforeField, true);
  assert.ok(steps[2]?.buttons.includes('Open recovery file…'));
  for (const item of steps) assert.doesNotMatch(item.text, OLD_WORDS);
});

void test('option B walks two counted steps and never asks to choose the file again', async () => {
  const steps = await walk(PREVIEW_ONBOARDING.FLOW_AUTO);
  assert.deepEqual(
    steps.map((item) => [item.title, item.step]),
    [
      ['Set up your wallet', 'Step 1 of 2'],
      ['Save your recovery file', 'Step 2 of 2'],
      ['Your wallet is ready', ''],
    ],
  );
  for (const item of steps) {
    assert.doesNotMatch(item.text, OLD_WORDS);
    assert.ok(!item.buttons.includes('Open recovery file…'));
    assert.ok(!item.buttons.includes('I already saved a file'));
  }
});

void test('option B keeps the buyer on the save step when the saved file does not open', async () => {
  const steps = await walk(PREVIEW_ONBOARDING.FLOW_AUTO, {
    [PREVIEW_ONBOARDING.VERIFY_QUERY]: PREVIEW_ONBOARDING.VERIFY_FAIL,
  });
  const last = steps.at(-1);
  assert.equal(last?.title, 'Save your recovery file');
  assert.equal(last?.step, 'Step 2 of 2');
  assert.match(last?.text ?? '', /did not open with this recovery password/);
  assert.ok(last?.buttons.includes('Skip for now'));
});
