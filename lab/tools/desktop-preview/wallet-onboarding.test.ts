import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, before, test } from 'node:test';

import { BACKUP_FLOW, WALLET } from '@gyblos/desktop/wallet';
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
  if (root) await rm(root, { recursive: true, force: true, maxRetries: 5 });
});

const OLD_WORDS = /backup|protected wallet|device approval|verif|unlock/i;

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
const ROUND_ONE_WORDS = { steps: [111, 164, 49], skip: 63 };
const atMostHalf = (steps: Snapshot[], before: readonly number[]) =>
  steps.forEach((item, index) =>
    assert.ok(
      item.words * 2 <= (before[index] ?? 0),
      `${item.title}: ${item.words} words`,
    ),
  );
const [HOME_FOLDER, OTHER_FOLDER] = PREVIEW_ONBOARDING.FOLDERS;
const savedLabel = (folder: string) => folder + '/' + BACKUP_FLOW.FILENAME;
async function probe(invoke: string, extra: Record<string, string> = {}) {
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
async function walk(extra: Record<string, string> = {}, changeFolder = false) {
  const parsed = await probe(
    `walkOnboarding(99, ${JSON.stringify(changeFolder)})`,
    extra,
  );
  assert.ok(Array.isArray(parsed));
  return parsed.map((item: Snapshot) => item);
}

void test('the gate walks two counted steps and never asks to choose the file again', async () => {
  const steps = await walk();
  assert.deepEqual(
    steps.map((item) => [item.title, item.step]),
    [
      ['Set up your wallet', 'Step 1 of 2'],
      ['Save your recovery file', 'Step 2 of 2'],
      ['Your wallet is ready', 'Ready'],
    ],
  );
  for (const item of steps) {
    assert.doesNotMatch(item.text, OLD_WORDS);
    assert.ok(!item.buttons.includes('Open recovery file…'));
    assert.ok(!item.buttons.includes('I already saved a file'));
  }
  atMostHalf(steps, ROUND_ONE_WORDS.steps);
});

void test('each step says in one line where the key stays and what the recovery file is for', async () => {
  const [setup, save] = await walk();
  assert.match(setup?.text ?? '', /encrypted by your system keychain/);
  assert.ok(setup?.tips.some((tip) => /macOS Keychain/.test(tip)));
  assert.match(save?.text ?? '', /restores your wallet in Gyblos/);
});

void test('the save step shows where the recovery file goes and the ready screen shows where it went', async () => {
  const steps = await walk({ 'slow-presence': '1' });
  const save = steps[1];
  assert.equal(save?.facts['Save to'], HOME_FOLDER);
  assert.ok(save?.buttons.includes('Change…'));
  assert.ok(save?.tips.some((tip) => /USB drive/.test(tip)));
  assert.equal(steps.at(-1)?.facts['Recovery file'], savedLabel(HOME_FOLDER));
  assert.match(save?.text ?? '', /no one can open the file/);
});

void test('Change… picks another folder and the ready screen names it', async () => {
  const steps = await walk({}, true);
  assert.equal(steps.at(-1)?.facts['Recovery file'], savedLabel(OTHER_FOLDER));
});

void test('the skip dialog keeps at most half of its round one words', async () => {
  const dialog = await probe('openSkipDialog()');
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

void test('the buyer stays on the save step when the saved file does not open', async () => {
  const steps = await walk({
    [PREVIEW_ONBOARDING.VERIFY_QUERY]: PREVIEW_ONBOARDING.VERIFY_FAIL,
  });
  const last = steps.at(-1);
  assert.equal(last?.title, 'Save your recovery file');
  assert.equal(last?.step, 'Step 2 of 2');
  assert.match(last?.text ?? '', /did not open\. Delete that file/);
  assert.ok(last?.buttons.includes('Skip for now'));
  assert.equal(last?.facts['Recovery file'], undefined);
});

void test('every setup step links to the wallet setup guide through the host action', async () => {
  const steps = await walk();
  for (const item of steps.slice(0, -1))
    assert.deepEqual(
      item.links.map(({ text, href, target }) => ({ text, href, target })),
      [{ text: 'Learn more', href: WALLET.GUIDE_URL, target: '' }],
      item.title,
    );
});

void test('sign-in copy fallback and existing-wallet access put the recovery file first', async () => {
  assert.equal(
    await probe('checkWalletAccess()', {
      access: 'github',
      cancel: '1',
      'copy-failed': '1',
    }),
    true,
  );
});

void test('locked backup setup returns to Billing after declined unlock', async () => {
  assert.equal(
    await probe('checkBillingReturn()', { access: 'billing', cancel: '1' }),
    true,
  );
});
