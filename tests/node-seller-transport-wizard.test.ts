import assert from 'node:assert/strict';
import { readdir } from 'node:fs/promises';
import { join } from 'node:path';
import test from 'node:test';

import { configOf, inDirectory, run } from './support/init-fixture';
import {
  daemonReady,
  installUnit,
  status,
  system,
  withHome,
} from './support/status-fixture';

const defaults = ['', '', '', '', ''];
const origin = 'https://seller.example.com';
const bind = '[::1]:9443';
const flags = [
  '--engine',
  'ollama',
  '--url',
  'http://127.0.0.1:11435',
  '--model',
  'qwen3:0.6b',
  '--daily-cap',
  '100000',
  '--per-buyer-cap',
  '1000',
];
const operatorConfig = [
  '--transport',
  'https',
  '--https-origin',
  origin,
  '--https-bind',
  bind,
];

void test('seller init keeps Enter private and y public on Iroh without another question', async () => {
  for (const choice of ['', 'n', 'y', 'yes']) {
    await inDirectory(async (directory) => {
      const result = await run(directory, [], {
        answers: [...defaults, choice],
      });
      assert.equal(result.code, 0, result.output);
      assert.equal(result.questions.length, 6);
      assert.match(
        result.questions.at(-1) ?? '',
        /Iroh.*\[y\/N\].*https.*both/,
      );
      const { file } = await configOf(join(directory, 'config.toml'));
      assert.equal(file.discovery?.publish, choice.startsWith('y'));
      assert.equal(file.transport, undefined);
    });
  }
});

void test('seller init offers the HTTPS routes without taking transport selection as consent', async () => {
  for (const mode of ['https', 'both']) {
    await inDirectory(async (directory) => {
      const result = await run(directory, [], {
        answers: [...defaults, mode, origin, '', ''],
      });
      assert.equal(result.code, 0, result.output);
      const { file } = await configOf(join(directory, 'config.toml'));
      assert.equal(file.discovery?.publish, false);
      assert.deepEqual(file.transport, {
        mode,
        https: { origin, host: '127.0.0.1', port: 8443 },
      });
      assert.match(result.questions[6] ?? '', /HTTPS origin.*port.*path/);
      assert.match(result.questions[7] ?? '', /127\.0\.0\.1:8443/);
      assert.equal(result.questions.length, 9);
      const consent = result.questions.at(-1) ?? '';
      assert.match(
        consent,
        /NodeId.*owner.*models.*prices.*retention.*availability/,
      );
      assert.match(consent, /public HTTPS origin/);
      assert.match(consent, /release version/);
      assert.match(result.output, /Discovery is off.*direct connections/);
      assert.match(consent, /bind address.*engine URL.*credentials/);
      assert.equal(consent.includes('Iroh availability'), mode === 'both');
      assert.match(consent, /\[y\/N\]: $/);
      assert.doesNotMatch(result.output + consent, /seller\.example\.com/);
    });
  }
});

void test('seller init signs up for public discovery only with separate consent and preserves the custom listener', () =>
  inDirectory(async (directory) => {
    const result = await run(directory, flags, {
      answers: [' BOTH ', origin, bind, 'yes'],
    });
    assert.equal(result.code, 0, result.output);
    const { file } = await configOf(join(directory, 'config.toml'));
    assert.equal(file.discovery?.publish, true);
    assert.deepEqual(file.transport, {
      mode: 'both',
      https: { origin, host: '::1', port: 9443 },
    });
    assert.equal(result.questions.length, 4);
    assert.doesNotMatch(result.output, /seller\.example\.com|9443/);
  }));

void test('seller init asks only for missing HTTPS fields and respects explicit publication flags', () =>
  inDirectory(async (directory) => {
    const setup = await run(
      directory,
      [...flags, '--transport', 'https', '--https-bind', bind, '--no-publish'],
      { answers: [origin] },
    );
    assert.equal(setup.code, 0, setup.output);
    assert.equal(setup.questions.length, 1);
    assert.match(setup.questions[0] ?? '', /HTTPS origin/);
    assert.equal(
      (await configOf(join(directory, 'config.toml'))).file.discovery?.publish,
      false,
    );
    const publish = await run(
      directory,
      [...flags, ...operatorConfig, '--force'],
      { answers: ['yes'] },
    );
    assert.equal(publish.code, 0, publish.output);
    assert.equal(publish.questions.length, 1);
    assert.match(publish.questions[0] ?? '', /public HTTPS origin/);
    assert.equal(
      (await configOf(join(directory, 'config.toml'))).file.discovery?.publish,
      true,
    );
    const all = await run(
      directory,
      [...flags, ...operatorConfig, '--publish', '--force'],
      { answers: [] },
    );
    assert.equal(all.code, 0, all.output);
    assert.deepEqual(all.questions, []);
    assert.match(all.output, /public HTTPS origin/);
  }));

void test('seller init explains a scripted publication without printing the actual HTTPS address', async () => {
  for (const json of [false, true]) {
    await inDirectory(async (directory) => {
      const result = await run(directory, [
        '--transport',
        'both',
        '--https-origin',
        origin,
        '--publish',
        ...(json ? ['--json'] : []),
      ]);
      assert.equal(result.code, 0, result.output);
      assert.deepEqual(result.questions, []);
      assert.match(result.output, /public HTTPS origin/);
      assert.match(result.output, /Iroh availability/);
      assert.match(result.output, /only the active route/);
      assert.match(result.output, /release version/);
      assert.doesNotMatch(result.output, /seller\.example\.com/);
    });
  }
});

void test('seller init refuses missing or invalid HTTPS origins and cancellation without writing any file', () =>
  inDirectory(async (directory) => {
    for (const [answers, cancelAt, diagnostic] of [
      [['https', ''], undefined, 'INIT_MISSING_VALUE'],
      [
        ['both', origin + '/private-canary', '', 'y'],
        undefined,
        'INIT_CONFIG_INVALID',
      ],
      [['both', origin, ''], 4, 'INIT_CANCELLED'],
    ] as const) {
      const result = await run(directory, flags, {
        answers: [...answers],
        cancelAt,
      });
      assert.notEqual(result.code, 0);
      assert.match(result.output, new RegExp(diagnostic));
      assert.doesNotMatch(
        result.output + result.questions.join(''),
        /private-canary/,
      );
      assert.deepEqual(await readdir(directory), []);
    }
    const json = await run(directory, ['--transport', 'https', '--json'], {
      answers: [origin],
    });
    assert.deepEqual(json.questions, []);
    assert.match(json.output, /INIT_CONFIG_INVALID/);
    assert.deepEqual(await readdir(directory), []);
  }));

void test('seller status reports a degraded dual start in text and JSON without disclosing internal details', () =>
  withHome(async (home) => {
    await installUnit(home);
    for (const [mode, missing] of [
      ['https', 'Iroh'],
      ['iroh', 'HTTPS'],
    ] as const) {
      await daemonReady(home, undefined, {
        configuredTransportMode: 'both',
        transportMode: mode,
        reason: 'private-canary',
        httpsOrigin: origin,
        offerTicket: 'ticket-canary',
      });
      const text = await status(home, system(home));
      const json = await status(home, system(home), ['--json']);
      assert.equal(text.code, 0, text.output);
      assert.equal(json.code, 0, json.output);
      assert.match(text.stdout, new RegExp('transport\\s+' + mode));
      assert.match(
        text.stdout,
        new RegExp('degraded\\s+.*both.*' + missing, 'i'),
      );
      assert.match(text.stdout, /Result: RUNNING/);
      assert.match(
        json.stdout,
        new RegExp('"transportMode":\\s*"' + mode + '"'),
      );
      assert.match(json.stdout, /"configuredTransportMode":\s*"both"/);
      assert.match(json.stdout, /"degraded":\s*true/);
      assert.doesNotMatch(
        text.output + json.output,
        /seller\.example\.com|canary/,
      );
    }
  }));

void test('seller status ignores inconsistent transport fields on healthy, legacy and nonready daemons', () =>
  withHome(async (home) => {
    await installUnit(home);
    for (const fields of [
      { transportMode: 'both', configuredTransportMode: 'both' },
      { transportMode: 'https', configuredTransportMode: 'iroh' },
      { transportMode: 'iroh', configuredTransportMode: 'private-canary' },
      { transportMode: 'private-canary', configuredTransportMode: 'both' },
      { configuredTransportMode: 'both' },
      {
        transportMode: 'iroh',
        configuredTransportMode: 'both',
        status: 'starting',
      },
      { transportMode: 'https', degraded: true },
    ]) {
      await daemonReady(home, undefined, fields);
      const text = await status(home, system(home));
      const json = await status(home, system(home), ['--json']);
      assert.doesNotMatch(
        text.output + json.output,
        /degraded|configuredTransportMode|private-canary/i,
      );
    }
  }));
