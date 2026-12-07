import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, before, test } from 'node:test';

import { DESKTOP } from '@gyblos/desktop/window-chrome';

import { buildPreview } from './build';
import { PREVIEW_ONBOARDING } from './constants';
import { previewSavedPath } from './onboarding-flow';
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
  words: number;
  facts: Record<string, string>;
  tips: string[];
  links: { text: string; href: string; target: string; rel: string }[];
}
const ROUND_ONE_WORDS = {
  [PREVIEW_ONBOARDING.FLOW_CHECK]: [124, 167, 109, 57],
  [PREVIEW_ONBOARDING.FLOW_AUTO]: [111, 164, 49],
  skip: 63,
};
const atMostHalf = (steps: Snapshot[], before: readonly number[]) =>
  steps.forEach((item, index) =>
    assert.ok(
      item.words * 2 <= (before[index] ?? 0),
      `${item.title}: ${item.words} words`,
    ),
  );
const [HOME_FOLDER, OTHER_FOLDER] = PREVIEW_ONBOARDING.FOLDERS;
const SAVED = previewSavedPath(HOME_FOLDER);
async function probe(
  flow: string,
  invoke: string,
  extra: Record<string, string> = {},
) {
  const source = await readFile(
    new URL('./check-wallet-onboarding.ts', import.meta.url),
    'utf8',
  );
  const result = await probePreview({
    root,
    dist,
    source,
    invoke,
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
  return parsed;
}
async function walk(
  flow: string,
  extra: Record<string, string> = {},
  changeFolder = false,
  alreadySaved = false,
) {
  const check = flow === PREVIEW_ONBOARDING.FLOW_CHECK;
  const parsed = await probe(
    flow,
    `walkOnboarding(${JSON.stringify(check)}, 99, ${JSON.stringify(changeFolder)}, ${JSON.stringify(alreadySaved)})`,
    extra,
  );
  assert.ok(Array.isArray(parsed));
  return parsed.map((item: Snapshot) => item);
}

void test('option A walks three counted steps and checks the file it just saved', async () => {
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
  assert.ok(steps[2]?.buttons.includes('Open recovery file…'));
  assert.equal(steps[2]?.facts['Recovery file'], SAVED);
  for (const item of steps) assert.doesNotMatch(item.text, OLD_WORDS);
  atMostHalf(steps, ROUND_ONE_WORDS[PREVIEW_ONBOARDING.FLOW_CHECK]);
});

void test('the save step shows where the recovery file goes and the ready screen shows where it went', async () => {
  for (const flow of [
    PREVIEW_ONBOARDING.FLOW_CHECK,
    PREVIEW_ONBOARDING.FLOW_AUTO,
  ]) {
    const steps = await walk(flow);
    const save = steps[1];
    assert.equal(save?.facts['Save to'], HOME_FOLDER, flow);
    assert.ok(save?.buttons.includes('Change…'), flow);
    assert.ok(
      save?.tips.some((tip) => /USB drive/.test(tip)),
      flow,
    );
    assert.equal(steps.at(-1)?.facts['Recovery file'], SAVED, flow);
    assert.match(
      save?.text ?? '',
      /no one can open the file/,
      `${flow} shows the forgotten password warning outside a tooltip`,
    );
  }
});

void test('Change… picks another folder and the ready screen names it', async () => {
  const steps = await walk(PREVIEW_ONBOARDING.FLOW_AUTO, {}, true);
  assert.equal(
    steps.at(-1)?.facts['Recovery file'],
    previewSavedPath(OTHER_FOLDER),
  );
});

void test('the skip dialog keeps at most half of its round one words', async () => {
  const dialog = await probe(PREVIEW_ONBOARDING.FLOW_CHECK, 'openSkipDialog()');
  assert.ok(
    dialog &&
      typeof dialog === 'object' &&
      'words' in dialog &&
      'text' in dialog,
  );
  assert.match(String(dialog.text), /lost or breaks/);
  assert.ok(
    Number(dialog.words) * 2 <= ROUND_ONE_WORDS.skip,
    `${String(dialog.words)} words`,
  );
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
  atMostHalf(steps, ROUND_ONE_WORDS[PREVIEW_ONBOARDING.FLOW_AUTO]);
});

void test('option B keeps the buyer on the save step when the saved file does not open', async () => {
  const steps = await walk(PREVIEW_ONBOARDING.FLOW_AUTO, {
    [PREVIEW_ONBOARDING.VERIFY_QUERY]: PREVIEW_ONBOARDING.VERIFY_FAIL,
  });
  const last = steps.at(-1);
  assert.equal(last?.title, 'Save your recovery file');
  assert.equal(last?.step, 'Step 2 of 2');
  assert.match(last?.text ?? '', /did not open\. Delete that file/);
  assert.ok(last?.buttons.includes('Skip for now'));
});

void test('every setup step links to the wallet setup guide in a new browser tab', async () => {
  for (const flow of [
    PREVIEW_ONBOARDING.FLOW_CHECK,
    PREVIEW_ONBOARDING.FLOW_AUTO,
  ]) {
    const steps = await walk(flow);
    for (const item of steps.slice(0, -1))
      assert.deepEqual(
        item.links,
        [
          {
            text: 'Learn more',
            href: 'https://docs.gyblos.com/en/buyers/desktop-app#first-open',
            target: '_blank',
            rel: 'noreferrer',
          },
        ],
        `${flow} ${item.title}`,
      );
  }
});

void test('a file saved in an earlier session shows no made-up path', async () => {
  const steps = await walk(PREVIEW_ONBOARDING.FLOW_CHECK, {}, false, true);
  assert.equal(steps[2]?.title, 'Check your recovery file');
  assert.equal(steps[2]?.facts['Recovery file'], undefined);
  assert.equal(steps.at(-1)?.title, 'Your wallet is ready');
  assert.equal(steps.at(-1)?.facts['Recovery file'], undefined);
});
