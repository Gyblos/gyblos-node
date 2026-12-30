import assert from 'node:assert/strict';
import { readdir, readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import test from 'node:test';

import { USAGE } from '@gyblos/node-app/cli';
import { SELLER_DOCS } from '@gyblos/node-app/constants';

import {
  DISCOVERY_BASE,
  DISCOVERY_NOW,
  fakeFetch,
  jsonResponse,
  sellersBody,
} from './support/discovery-fixture';
import { configOf, inDirectory, run } from './support/init-fixture';
import {
  daemonReady,
  daemonStatus,
  installUnit,
  status,
  system,
  withHome,
} from './support/status-fixture';

const origin = 'https://seller.example.com';
const bind = '[::1]:9111';
const https = ['--transport', 'https', '--https-origin', origin];

void test('seller init preserves the exact default Iroh config and question count even when explicitly selected', () =>
  inDirectory(async (directory) => {
    const path = join(directory, 'config.toml');
    const normal = await run(directory, [], { answers: [] });
    assert.equal(normal.code, 0, normal.output);
    const url =
      process.platform === 'win32'
        ? 'http://127.0.0.1:11434'
        : 'http://127.0.0.1:11435';
    const expected = [
      `# Written by \`gyblos seller init\`. Check it with \`gyblos doctor\`; ${SELLER_DOCS.CONFIGURATION} lists every key.`,
      '',
      'version = 1',
      '',
      '[node]',
      'network = "mainnet"',
      '',
      '[discovery]',
      'publish = false',
      '',
      '[[offers]]',
      'model = "qwen3:0.6b"',
      `engine = { kind = "ollama", url = "${url}" }`,
      'free = { daily_token_cap = 200000, per_buyer_cap = 50000 }',
      '',
    ].join('\n');
    assert.equal(await readFile(path, 'utf8'), expected);
    const explicit = await run(directory, ['--transport', 'iroh', '--force'], {
      answers: [],
    });
    assert.equal(explicit.code, normal.code);
    assert.equal(explicit.output, normal.output);
    assert.deepEqual(explicit.questions, [
      ...normal.questions.slice(0, -1),
      'List this seller in the public discovery index? [y/N]: ',
    ]);
    assert.equal(await readFile(path, 'utf8'), expected);
  }));

void test('seller init writes an HTTPS-only transport with default listener and explains TLS setup', () =>
  inDirectory(async (directory) => {
    const result = await run(directory, https);
    assert.equal(result.code, 0, result.output);
    const path = join(directory, 'config.toml');
    const { file } = await configOf(path);
    assert.deepEqual(file.transport, {
      mode: 'https',
      https: { origin, host: '127.0.0.1', port: 8443 },
    });
    const text = await readFile(path, 'utf8');
    assert.match(
      text,
      /\[transport\]\nmode = "https"\nhttps_origin = "https:\/\/seller\.example\.com"\n/,
    );
    assert.doesNotMatch(text, /https_bind|relay_only|external_addr/);
    assert.match(result.stdout, /tls-cert\.pem.*tls-key\.pem/);
    assert.doesNotMatch(result.output, /seller\.example\.com/);
    assert.deepEqual(await readdir(directory), ['config.toml']);
  }));

void test('seller init writes both transports and a custom bind independently of engine URL and publishing', () =>
  inDirectory(async (directory) => {
    const result = await run(directory, [
      '--transport',
      'both',
      '--https-origin',
      origin,
      '--https-bind',
      bind,
      '--publish',
      '--json',
    ]);
    assert.equal(result.code, 0, result.output);
    const path = join(directory, 'config.toml');
    const { file, settings } = await configOf(path);
    assert.deepEqual(file.transport, {
      mode: 'both',
      https: { origin, host: '::1', port: 9111 },
    });
    assert.equal(file.discovery?.publish, true);
    assert.equal(settings.offers[0]?.engine.kind, 'ollama');
    assert.match(
      await readFile(path, 'utf8'),
      /^https_bind = "\[::1\]:9111"$/m,
    );
    assert.match(result.stdout, /"transportMode":\s*"both"/);
    assert.match(result.stdout, /tls-cert\.pem.*tls-key\.pem/);
    assert.doesNotMatch(result.output, /seller\.example\.com|9111/);
  }));

void test('seller init rejects invalid modes, origins, binds and combinations before overwriting an existing config', () =>
  inDirectory(async (directory) => {
    const path = join(directory, 'config.toml');
    assert.equal((await run(directory, [])).code, 0);
    const existing = await readFile(path, 'utf8');
    for (const args of [
      ['--transport', 'unknown-canary'],
      ['--transport', ''],
      ['--https-origin', origin],
      ['--transport', 'iroh', '--https-bind', bind],
      ['--transport', 'iroh', '--https-origin', origin],
      ['--transport', 'https'],
      ['--transport', 'both', '--https-bind', bind],
      [
        '--transport',
        'https',
        '--https-origin',
        'https://user:secret-canary@seller.example.com',
      ],
      ['--transport', 'both', '--https-origin', origin + '/secret-canary'],
      ['--transport', 'https', '--https-origin', origin + '"\n[secret-canary]'],
      [...https, '--https-bind', ''],
      [...https, '--https-bind', 'secret-canary:443'],
      [...https, '--https-bind', '127.0.0.1:65536'],
    ]) {
      for (const json of [false, true]) {
        const result = await run(directory, [
          ...args,
          '--force',
          ...(json ? ['--json'] : []),
        ]);
        assert.equal(result.code, 1, result.output);
        assert.match(result.output, /INIT_CONFIG_INVALID/);
        assert.doesNotMatch(result.output, /canary|seller\.example\.com/);
        assert.equal(await readFile(path, 'utf8'), existing);
      }
    }
  }));

void test('seller init advertises transport flags and the status command refuses them', () =>
  withHome(async (home) => {
    assert.match(
      USAGE,
      /gyblos seller init .*--transport iroh\|https\|both.*--https-origin.*--https-bind/,
    );
    for (const args of [
      ['--transport', 'https'],
      ['--https-bind', bind],
      ['--https-origin', origin],
    ]) {
      const result = await status(home, system(home), args);
      assert.equal(result.code, 1);
      assert.match(result.stderr, /Usage:/);
    }
  }));

void test('seller status shows the mode reported by the ready daemon without exposing tickets or addresses', () =>
  withHome(async (home) => {
    await installUnit(home);
    for (const mode of ['https', 'both']) {
      await daemonReady(home, undefined, {
        transportMode: mode,
        httpsOrigin: origin,
        offerTicket: 'secret-canary',
      });
      const text = await status(home, system(home));
      assert.equal(text.code, 0, text.output);
      assert.match(
        text.stdout,
        new RegExp('^  transport\\s+' + mode + '$', 'm'),
      );
      const json = await status(home, system(home), ['--json']);
      assert.equal(json.code, 0, json.output);
      assert.match(
        json.stdout,
        new RegExp('"daemon":\\s*\\{[^}]*"transportMode":\\s*"' + mode + '"'),
      );
      assert.doesNotMatch(
        text.output + json.output,
        /canary|seller\.example\.com/,
      );
    }
  }));

void test('seller status never guesses a transport from missing, invalid or stale startup fields', () =>
  withHome(async (home) => {
    await installUnit(home);
    for (const fields of [
      { status: 'ready' },
      { status: 'ready', transportMode: 'secret-canary' },
      { status: 'starting', transportMode: 'both' },
    ]) {
      await daemonStatus(home, { ...fields, nodeId: home.nodeId });
      const text = await status(home, system(home));
      const json = await status(home, system(home), ['--json']);
      assert.doesNotMatch(
        text.output + json.output,
        /transportMode|^  transport\s|canary/m,
      );
    }
  }));

void test('seller status queries the right transport on every online page and leaves offline checks local', () =>
  withHome(async (home) => {
    await installUnit(home);
    await writeFile(
      join(home.root, 'config.toml'),
      `version = 1\n[node]\nnetwork = "devnet"\n[discovery]\npublish = true\nurl = "${DISCOVERY_BASE}"\n`,
    );
    for (const [mode, transport, configured] of [
      ['https', 'https', undefined],
      ['both', 'auto', undefined],
      ['iroh', null, undefined],
      [undefined, null, undefined],
      ['https', 'https', 'both'],
      ['iroh', null, 'both'],
    ] as const) {
      await daemonReady(home, undefined, {
        transportMode: mode,
        configuredTransportMode: configured,
      });
      const index = fakeFetch((call) =>
        call.url.includes('/sellers')
          ? jsonResponse(
              200,
              sellersBody([], call.url.includes('cursor=') ? null : 'page2'),
            )
          : jsonResponse(404, { error: 'NOT_FOUND' }),
      );
      const fake = system(home, {
        fetch: index.fetch,
        now: () => DISCOVERY_NOW,
      });
      await status(home, fake);
      assert.equal(index.calls.length, 0);
      const result = await status(home, fake, ['--online']);
      const pages = index.calls.filter((call) => call.url.includes('/sellers'));
      assert.equal(pages.length, 2, result.output);
      for (const page of pages) {
        assert.equal(
          new URL(page.url).searchParams.get('transport'),
          transport,
        );
        assert.equal(page.url.includes(home.nodeId), false);
      }
    }
  }));
