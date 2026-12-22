import assert from 'node:assert/strict';
import { chmod, readFile, writeFile } from 'node:fs/promises';
import { dirname } from 'node:path';
import { test } from 'node:test';

import { FILE_MODES } from '@gyblos/config';

import { CLI_E2E } from '../support/cli-e2e-constants';
import {
  CLI_E2E_OFFERS,
  cliE2eHost,
  type CliE2eHost,
} from '../support/cli-e2e-host';
import { NATIVE_CAPABILITY } from '../support/native-runtime';

type Buyer = Awaited<ReturnType<CliE2eHost['buyer']>>;

const BUSY = /another buyer is running; stop the other buyer first/;
const INVALID = /the buyer config\.toml is not valid/;
const UNSAFE =
  /The buyer folder could not be checked safely\. Make sure it belongs to you and only you can open it/;

const STOPPED_SETTINGS = [
  ['max', '0.4'],
  ['when-exhausted', 'ask'],
  ['max-channels', '2'],
];
const SETTINGS = [...STOPPED_SETTINGS, ['auto', 'off'], ['code', 'off']];

async function refuses(
  buyer: Buyer,
  commands: readonly (readonly string[])[],
  expected: { text: RegExp; code: string },
) {
  const before = await readFile(buyer.configPath, 'utf8');
  for (const words of commands) {
    const args = ['buyer', ...words];
    const text = await buyer.run(args);
    assert.deepEqual([words, text.code, text.stdout], [words, 1, '']);
    assert.match(text.stderr, expected.text, args.join(' '));
    assert.doesNotMatch(text.stderr, /buyer init/, args.join(' '));
    const json = await buyer.run([...args, '--json']);
    assert.deepEqual([words, json.code, json.stderr], [words, 1, '']);
    const document = JSON.parse(json.stdout) as {
      ok: boolean;
      code: string;
      message: string;
    };
    assert.deepEqual(
      [words, document.ok, document.code],
      [words, false, expected.code],
    );
    assert.match(document.message, expected.text, args.join(' '));
  }
  assert.equal(await readFile(buyer.configPath, 'utf8'), before);
}

void test(
  'buyer commands name the running buyer, the invalid config or the unsafe folder that stopped them',
  { skip: NATIVE_CAPABILITY.transportSkip, timeout: CLI_E2E.caseMs },
  async () => {
    const host = await cliE2eHost();
    try {
      const seller = await host.seller(CLI_E2E_OFFERS.FREE);
      const buyer = await host.buyer([seller]);
      const valid = await readFile(buyer.configPath, 'utf8');

      await buyer.start();
      await refuses(buyer, STOPPED_SETTINGS, {
        text: BUSY,
        code: 'CLI_ALREADY_RUNNING',
      });
      assert.equal((await buyer.current().stop()).code, 0);
      assert.equal((await buyer.run(['buyer', 'max', '0.4'])).code, 0);

      await writeFile(buyer.configPath, valid + '\nunknown_setting = 1\n');
      await refuses(buyer, [...SETTINGS, ['sellers'], ['agent', 'codex']], {
        text: INVALID,
        code: 'CLI_CONFIG_INVALID',
      });
      await writeFile(buyer.configPath, valid);

      const home = dirname(buyer.configPath);
      await chmod(home, 0o750);
      await refuses(buyer, [...SETTINGS, ['balance'], ['chat']], {
        text: UNSAFE,
        code: 'CLI_PRIVATE_FILE_UNREADABLE',
      });
      for (const command of ['start', 'free']) {
        const started = await buyer.run(['buyer', command]);
        assert.equal(started.code, 1);
        assert.match(started.stderr, UNSAFE);
      }
      await chmod(home, FILE_MODES.privateDirectory);
      assert.equal((await buyer.run(['buyer', 'code', 'off'])).code, 0);
    } finally {
      await host.close();
    }
  },
);

void test(
  'buyer settings and agent answer a wrong value with their usage',
  { skip: NATIVE_CAPABILITY.transportSkip, timeout: CLI_E2E.caseMs },
  async () => {
    const host = await cliE2eHost();
    try {
      const buyer = await host.buyer([await host.seller(CLI_E2E_OFFERS.FREE)]);
      const before = await readFile(buyer.configPath, 'utf8');
      for (const words of [
        ['auto', 'cheap', '2'],
        ['auto', '1', '-2'],
        ['when-exhausted', 'continue', 'lots'],
        ['max', '1,5'],
        ['max-channels', '0'],
        ['agent', 'codex', '--token-env', '1BAD'],
        ['sellers', '--model', 'not a model'],
      ]) {
        const refused = await buyer.run(['buyer', ...words]);
        assert.deepEqual([words, refused.code], [words, 1]);
        assert.match(
          refused.stderr,
          new RegExp(`^Usage: gyblos buyer ${words[0]} `),
        );
        const json = await buyer.run(['buyer', ...words, '--json']);
        const document = JSON.parse(json.stdout) as { code: string };
        assert.deepEqual(
          [words, json.code, document.code],
          [words, 1, 'CLI_USAGE'],
        );
      }
      assert.equal(await readFile(buyer.configPath, 'utf8'), before);
    } finally {
      await host.close();
    }
  },
);
