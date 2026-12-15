import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';

import { findScenarios, SCENARIOS } from '../support/scenario/scenarios';
import type { TranscriptRecord } from '../support/scenario/types';

const run = promisify(execFile);
const root = resolve(fileURLToPath(new URL('../..', import.meta.url)));
const cli = resolve(root, 'lab/tools/scenario/cli.ts');
const node = (args: readonly string[]) =>
  run(process.execPath, ['--import', 'tsx', cli, ...args], {
    cwd: root,
    maxBuffer: 16 * 1024 * 1024,
  });

void test('the scenario map names each flow with its behaviour, entry, files and final journal', async () => {
  const { stdout } = await node(['list']);
  for (const scenario of SCENARIOS) {
    assert.match(stdout, new RegExp(`^${scenario.name}$`, 'm'));
    assert.ok(scenario.behaviour.length > 20);
    assert.ok(scenario.entry.length > 0);
    assert.ok(scenario.files.length > 0);
    assert.ok(scenario.expectedJournal.length > 0);
  }
  assert.equal(SCENARIOS.length, 5);
  assert.deepEqual(
    findScenarios('crash').map((scenario) => scenario.name),
    ['recover-after-crash'],
  );
  const { stdout: found } = await node(['list', '--find', 'settle']);
  assert.match(found, /settle-partial/);
  assert.doesNotMatch(found, /happy-path/);
});

for (const name of ['happy-path', 'renew-before-expiry'])
  void test(
    `two consecutive runs of ${name} produce the same transcript apart from the wall-clock start line`,
    { timeout: 180_000 },
    async () => {
      const directory = await mkdtemp(join(tmpdir(), 'gyblos-scenario-test-'));
      try {
        const first = join(directory, 'first.jsonl');
        const second = join(directory, 'second.jsonl');
        await node([name, '--jsonl', first]);
        await node([name, '--jsonl', second]);
        const firstLines = (await readFile(first, 'utf8')).trim().split('\n');
        const secondLines = (await readFile(second, 'utf8')).trim().split('\n');
        const header = JSON.parse(firstLines[0] ?? '') as TranscriptRecord;
        assert.equal(header.kind, 'run');
        assert.equal(header.scenario, name);
        assert.deepEqual(firstLines.slice(1), secondLines.slice(1));
        const records = firstLines.map(
          (line) => JSON.parse(line) as TranscriptRecord,
        );
        assert.ok(records.some((record) => record.kind === 'http'));
        assert.ok(records.some((record) => record.kind === 'chain'));
        const journal = records.filter((record) => record.kind === 'journal');
        const last = journal.at(-1);
        assert.ok(last && last.kind === 'journal');
        assert.equal(last.after?.state, 'open');
        assert.equal(
          last.after?.cumulativeAtomic,
          name === 'happy-path' ? '8' : '728',
        );
      } finally {
        await rm(directory, { recursive: true, force: true });
      }
    },
  );
