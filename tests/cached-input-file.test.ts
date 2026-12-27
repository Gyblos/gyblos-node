import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import {
  mkdtemp,
  readdir,
  readFile,
  rm,
  symlink,
  writeFile,
} from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import test from 'node:test';

import {
  openCachedInput,
  parseCachedInput,
  recentCachedInput,
} from '@gyblos/node/cached-input';
import { CACHED_INPUT } from '@gyblos/node/constants';

const DAY = 86_400_000;
const NOW = 20_000 * DAY + 5;

async function withFile(run: (path: string) => Promise<void>) {
  const root = await mkdtemp(join(tmpdir(), 'gyblos-cache-'));
  try {
    await run(join(root, 'cached-input.json'));
  } finally {
    await rm(root, { recursive: true, force: true });
  }
}
const stored = async (path: string) =>
  recentCachedInput(parseCachedInput(await readFile(path, 'utf8'))!, NOW);

void test('cached input adds up by model over seven days, across restarts, and older days go', () =>
  withFile(async (path) => {
    let now = NOW - 7 * DAY;
    const open = () => openCachedInput({ path, now: () => now });
    const first = await open();
    first.record('model-a', { inputTokens: 777_777, cachedTokens: 777_777 });
    await first.close();
    now = NOW - 6 * DAY;
    const second = await open();
    second.record('model-a', { inputTokens: 100, cachedTokens: 40 });
    second.record('model-b', { inputTokens: 50 });
    await second.close();
    now = NOW;
    const third = await open();
    third.record('model-a', { inputTokens: 100, cachedTokens: 0 });
    third.record('model-a', { inputTokens: 70 });
    third.record('model-a', { inputTokens: 0, cachedTokens: 0 });
    await third.close();
    assert.deepEqual(await stored(path), [
      {
        modelId: 'model-a',
        answers: 3,
        reported: 2,
        inputTokens: 200,
        cachedTokens: 40,
      },
      {
        modelId: 'model-b',
        answers: 1,
        reported: 0,
        inputTokens: 0,
        cachedTokens: 0,
      },
    ]);
    assert.equal((await readFile(path, 'utf8')).includes('777777'), false);
  }));

void test('a damaged file starts again and a failed write reports once without touching the answer', () =>
  withFile(async (path) => {
    await writeFile(path, '{"version":1,"days":[{"day":-1}]}');
    const usage = await openCachedInput({ path, now: () => NOW });
    usage.record('model-a', { inputTokens: 10, cachedTokens: 5 });
    await usage.close();
    assert.equal((await stored(path))[0]!.cachedTokens, 5);
    const records: Record<string, unknown>[] = [];
    const broken = await openCachedInput({
      path: join(path, 'not-a-directory'),
      now: () => NOW,
      diagnostics: (record) => {
        records.push({ ...record });
      },
    });
    broken.record('private-canary', { inputTokens: 10, cachedTokens: 5 });
    await broken.close();
    broken.record('private-canary', { inputTokens: 10, cachedTokens: 5 });
    await broken.close();
    assert.equal(records.length, 1);
    assert.equal(records[0]!.code, 'SELLER_CACHED_INPUT_WRITE_FAILED');
    assert.doesNotMatch(JSON.stringify(records), /private-canary|not-a-dir/);
  }));

void test('a cached input file that is too large, a link or a pipe is never read, and counting starts again', () =>
  withFile(async (path) => {
    const row = {
      day: 20_000,
      modelId: 'model-a',
      answers: 1,
      reported: 1,
      inputTokens: 1_000,
      cachedTokens: 1_000,
    };
    const text = JSON.stringify({ version: 1, days: [row] });
    const restarted = async () => {
      const usage = await openCachedInput({ path, now: () => NOW });
      usage.record('model-a', { inputTokens: 10, cachedTokens: 5 });
      await usage.close();
      return (await stored(path))[0]!.inputTokens;
    };
    await writeFile(path, text);
    assert.equal(await restarted(), 1_010);
    await writeFile(path, text + ' '.repeat(CACHED_INPUT.maxBytes));
    assert.equal(await restarted(), 10);
    if (process.platform === 'win32') return;
    const target = join(dirname(path), 'target.json');
    await writeFile(target, text);
    await rm(path);
    await symlink(target, path);
    assert.equal(await restarted(), 10);
    assert.equal(await readFile(target, 'utf8'), text);
    await rm(path);
    execFileSync('mkfifo', [path]);
    assert.equal(await restarted(), 10);
  }));

void test('answers that arrive during a write are all kept, and no temporary file is left', () =>
  withFile(async (path) => {
    const usage = await openCachedInput({ path, now: () => NOW });
    for (let answer = 0; answer < 200; answer++) {
      usage.record('model-a', { inputTokens: 10, cachedTokens: 5 });
      if (answer % 50 === 0) await new Promise((next) => setImmediate(next));
    }
    await usage.close();
    assert.equal((await stored(path))[0]!.answers, 200);
    assert.deepEqual(await readdir(dirname(path)), ['cached-input.json']);
  }));

void test('a clock that steps back hides later days without deleting them', () =>
  withFile(async (path) => {
    let now = NOW;
    const usage = await openCachedInput({ path, now: () => now });
    usage.record('model-a', { inputTokens: 100, cachedTokens: 40 });
    now = NOW - DAY;
    usage.record('model-a', { inputTokens: 10, cachedTokens: 5 });
    await usage.close();
    assert.equal((await stored(path))[0]!.inputTokens, 110);
    const days = parseCachedInput(await readFile(path, 'utf8'))!;
    assert.equal(recentCachedInput(days, now)[0]!.inputTokens, 10);
  }));

void test('a count too large to add is skipped and the file stays readable', () =>
  withFile(async (path) => {
    const usage = await openCachedInput({ path, now: () => NOW });
    const most = Number.MAX_SAFE_INTEGER;
    usage.record('model-a', { inputTokens: most - 1, cachedTokens: 5 });
    usage.record('model-a', { inputTokens: 10, cachedTokens: 5 });
    await usage.close();
    const [total] = await stored(path);
    assert.equal(total!.inputTokens, most - 1);
    assert.equal(total!.answers, 1);
  }));

void test('only a well-formed cached input file is read', () => {
  const row = {
    day: 20_000,
    modelId: 'model-a',
    answers: 2,
    reported: 1,
    inputTokens: 10,
    cachedTokens: 5,
  };
  const text = (value: unknown) => JSON.stringify({ version: 1, days: value });
  assert.deepEqual(parseCachedInput(text([row])), [row]);
  for (const bad of [
    '{',
    'null',
    JSON.stringify({ version: 2, days: [row] }),
    text({}),
    text([{ ...row, cachedTokens: 11 }]),
    text([{ ...row, reported: 3 }]),
    text([{ ...row, answers: 1.5 }]),
    text([{ ...row, modelId: 'x\u001b[31m' }]),
  ])
    assert.equal(parseCachedInput(bad), undefined, bad);
});
