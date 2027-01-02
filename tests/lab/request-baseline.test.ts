import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { mkdtemp, readdir, realpath, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { text } from 'node:stream/consumers';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

import { ACCEPTANCE } from '@gyblos/lab-harness/acceptance/constants';

import { CLI_E2E } from '../support/cli-e2e-constants';
import { cliE2eUntil } from '../support/cli-e2e-wait';
import { NATIVE_CAPABILITY } from '../support/native-runtime';
import {
  BASELINE_PATHS,
  BASELINE_SEGMENTS,
} from '../support/request-baseline/constants';
import { median } from '../support/request-baseline/report';
import {
  baselineOptions,
  runBaseline,
} from '../support/request-baseline/runner';

const BASELINE_TEXT = 'baseline-w0';
const HOMES_WITH_A_BUYER = 4;
const CLI = fileURLToPath(
  new URL('../../lab/tools/request-baseline/cli.ts', import.meta.url),
);

void test(
  'one baseline round proves a free, an opened and a reused path and times each on the client clock',
  { skip: NATIVE_CAPABILITY.transportSkip, timeout: CLI_E2E.caseMs },
  async () => {
    const { options } = baselineOptions(['--rounds', '1', '--overhead', '2']);
    const result = await runBaseline(options);
    assert.deepEqual(result.problems, []);
    assert.deepEqual(
      result.paths.map(({ path, attempts, outcomes }) => [
        path,
        attempts,
        outcomes,
      ]),
      [
        [BASELINE_PATHS.FREE_FIRST, 1, { complete: 1 }],
        [BASELINE_PATHS.FREE_REPEAT, 2, { complete: 2 }],
        [BASELINE_PATHS.PAID_OPEN, 1, { complete: 1 }],
        [BASELINE_PATHS.PAID_REUSE, 2, { complete: 2 }],
      ],
    );
    for (const { segments } of result.paths)
      for (const { segment, ms } of segments)
        assert.ok(ms.p50 !== null && ms.p50 >= 0, segment);
    const wait = result.paths[0]!.segments.find(
      ({ segment }) => segment === BASELINE_SEGMENTS.ENGINE_WAIT,
    );
    assert.ok(wait!.ms.p50! >= options.engineFirstMs - 1);
    for (const { chainReads, transactions, channel } of result.preparation)
      assert.deepEqual([chainReads, transactions, channel], [0, 0, null]);
    assert.ok(result.terminal.firstTextMs.p50! > 0);
    assert.equal(result.overhead?.onMinusOffMs.n, 2);
    const text = JSON.stringify(result);
    for (const secret of ['synthetic question', 'http://', BASELINE_TEXT])
      assert.equal(text.includes(secret), false, secret);
  },
);

void test(
  'repeated paid answers are not slowed by the pace of the tool, and each owns its late chain read',
  { skip: NATIVE_CAPABILITY.transportSkip, timeout: CLI_E2E.caseMs },
  async () => {
    const { options } = baselineOptions([
      ...['--rounds', '1', '--repeats', '6'],
      ...['--chain-read-ms', '0', '--seller-message-ms', '0'],
    ]);
    const { problems, samples } = await runBaseline(options);
    assert.deepEqual(problems, []);
    const reused = samples.filter(
      ({ path }) => path === BASELINE_PATHS.PAID_REUSE,
    );
    assert.deepEqual(
      reused.map(({ buyerReads, timedReads }) => [buyerReads, timedReads]),
      reused.map(() => [1, 0]),
    );
    const waits = reused.map(
      ({ answer }) => answer.firstTextMs! - answer.sentMs,
    );
    const early = median(waits.slice(0, 3))!;
    const late = median(waits.slice(3))!;
    assert.ok(late < early * 2, `${early} ms, then ${late} ms`);
  },
);

void test(
  'stopping the command closes its processes and removes their homes',
  { skip: NATIVE_CAPABILITY.transportSkip, timeout: CLI_E2E.caseMs },
  async () => {
    const base = await mkdtemp(join(await realpath(tmpdir()), 'gyblos-stop-'));
    const homes = async () =>
      (await readdir(base)).filter((name) =>
        name.startsWith(ACCEPTANCE.temporaryPrefix),
      );
    const command = spawn(
      process.execPath,
      ['--import', import.meta.resolve('tsx'), CLI, '--rounds', '5'],
      {
        env: { ...process.env, TMPDIR: base },
        stdio: ['ignore', 'ignore', 'pipe'],
      },
    );
    const exited = once(command, 'exit');
    const errors = text(command.stderr);
    try {
      await cliE2eUntil(
        async () =>
          (await homes()).length >= HOMES_WITH_A_BUYER ? true : undefined,
        () => undefined,
        'request baseline buyer home',
      );
      command.kill('SIGTERM');
      const [code] = (await exited) as [number | null];
      assert.equal(code, 1);
      assert.match(await errors, /^Stopped; no result\.$/m);
      assert.deepEqual(await homes(), []);
    } finally {
      if (command.exitCode === null) {
        command.kill('SIGTERM');
        await exited;
      }
      await rm(base, { recursive: true, force: true });
    }
  },
);
