import assert from 'node:assert/strict';
import { chmod, mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { test } from 'node:test';

import { FILE_MODES } from '@gyblos/config';
import {
  LEGACY_LOCAL_PATHS,
  ROLE_FILES,
  rolePathIn,
} from '@gyblos/config/home';
import { batchPoolPathsIn } from '@gyblos/config/home-payments';
import { createAcceptanceWorkspace } from '@gyblos/lab-harness/acceptance/workspace';

import { CLI_E2E } from '../support/cli-e2e-constants';
import {
  CLI_E2E_OFFERS,
  cliE2eHost,
  type CliE2eHost,
} from '../support/cli-e2e-host';
import { cliE2eEnvironment, cliE2eRun } from '../support/cli-e2e-process';
import { NATIVE_CAPABILITY } from '../support/native-runtime';

type Buyer = Awaited<ReturnType<CliE2eHost['buyer']>>;

const BUSY = /Another Gyblos buyer is running with this home\. Stop it first: /;
const INVALID = /the buyer config\.toml is not valid/;
const UNSAFE =
  /The buyer folder could not be checked safely\. Make sure it belongs to you and only you can open it/;

const UNSAFE_FOLDER = {
  text: UNSAFE,
  code: 'CLI_PRIVATE_FILE_UNREADABLE',
};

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
  'buyer settings name the running buyer that stopped them',
  { skip: NATIVE_CAPABILITY.transportSkip, timeout: CLI_E2E.caseMs },
  async () => {
    const host = await cliE2eHost();
    try {
      const buyer = await host.buyer([await host.seller(CLI_E2E_OFFERS.FREE)]);
      await buyer.start();
      await refuses(buyer, STOPPED_SETTINGS, {
        text: BUSY,
        code: 'CLI_ALREADY_RUNNING',
      });
      assert.equal((await buyer.current().stop()).code, 0);
      assert.equal((await buyer.run(['buyer', 'max', '0.4'])).code, 0);
    } finally {
      await host.close();
    }
  },
);

void test(
  'buyer commands name the invalid config that stopped them',
  { skip: NATIVE_CAPABILITY.transportSkip, timeout: CLI_E2E.caseMs },
  async () => {
    const host = await cliE2eHost();
    try {
      const buyer = await host.buyer([await host.seller(CLI_E2E_OFFERS.FREE)]);
      const valid = await readFile(buyer.configPath, 'utf8');
      await writeFile(buyer.configPath, valid + '\nunknown_setting = 1\n');
      await refuses(buyer, [...SETTINGS, ['sellers'], ['agent', 'codex']], {
        text: INVALID,
        code: 'CLI_CONFIG_INVALID',
      });
    } finally {
      await host.close();
    }
  },
);

void test(
  'buyer settings name the unsafe folder that stopped them',
  { skip: NATIVE_CAPABILITY.transportSkip, timeout: CLI_E2E.caseMs },
  async () => {
    const host = await cliE2eHost();
    try {
      const buyer = await host.buyer([await host.seller(CLI_E2E_OFFERS.FREE)]);
      const home = dirname(buyer.configPath);
      await chmod(home, 0o750);
      await refuses(buyer, SETTINGS, UNSAFE_FOLDER);
      await chmod(home, FILE_MODES.privateDirectory);
      assert.equal((await buyer.run(['buyer', 'code', 'off'])).code, 0);
    } finally {
      await host.close();
    }
  },
);

void test(
  'buyer balance, chat, start and free name the unsafe folder that stopped them',
  { skip: NATIVE_CAPABILITY.transportSkip, timeout: CLI_E2E.caseMs },
  async () => {
    const host = await cliE2eHost();
    try {
      const buyer = await host.buyer([await host.seller(CLI_E2E_OFFERS.FREE)]);
      await chmod(dirname(buyer.configPath), 0o750);
      await refuses(buyer, [['balance'], ['chat']], UNSAFE_FOLDER);
      for (const command of ['start', 'free']) {
        const started = await buyer.run(['buyer', command]);
        assert.equal(started.code, 1);
        assert.match(started.stderr, UNSAFE);
      }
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

void test(
  'buyer commands blame another buyer, the settings or the folder only when that is the cause',
  { skip: NATIVE_CAPABILITY.transportSkip, timeout: CLI_E2E.caseMs },
  async () => {
    const host = await cliE2eHost();
    try {
      const buyer = await host.buyer([await host.seller(CLI_E2E_OFFERS.FREE)]);
      const valid = await readFile(buyer.configPath, 'utf8');
      const unreadable = {
        text: /Check that the home directory belongs to this account\.$/m,
        code: 'CLI_PRIVATE_FILE_UNREADABLE',
      };

      await chmod(buyer.configPath, 0o644);
      await refuses(
        buyer,
        [
          ['max-channels', '2'],
          ['code', 'off'],
          ['sellers'],
          ['agent', 'codex'],
        ],
        unreadable,
      );
      await chmod(buyer.configPath, FILE_MODES.privateFile);

      const { directory } = batchPoolPathsIn(buyer.env);
      await mkdir(directory, {
        recursive: true,
        mode: FILE_MODES.privateDirectory,
      });
      await chmod(directory, 0o755);
      await refuses(buyer, [['max-channels', '2']], {
        ...unreadable,
        text: /Your payment records .* Do not delete them: /,
      });
      await chmod(directory, FILE_MODES.privateDirectory);

      const lock = rolePathIn(buyer.env, 'buyer', ROLE_FILES.buyerInitLock);
      await writeFile(
        lock,
        JSON.stringify({ pid: 1, host: 'another-host.invalid' }),
        { mode: FILE_MODES.privateFile },
      );
      await refuses(buyer, [['auto', 'off']], unreadable);
      await rm(lock);

      const channels = /^\[channels\]\n/m;
      await writeFile(
        buyer.configPath,
        channels.test(valid)
          ? valid.replace(channels, '[channels]\nchannel_id = "synthetic"\n')
          : `${valid}\n[channels]\nchannel_id = "synthetic"\n`,
      );
      await refuses(buyer, [['sellers'], ['agent', 'codex']], {
        text: /remove channel_id from \[channels\] in the buyer config\.toml/,
        code: 'CLI_CONFIG_INVALID',
      });
    } finally {
      await host.close();
    }
  },
);

void test(
  'old data in the working directory never makes a missing buyer folder look unsafe',
  { timeout: CLI_E2E.caseMs },
  async () => {
    for (const words of [['start'], ['chat'], ['balance'], ['code', 'off']]) {
      const workspace = await createAcceptanceWorkspace();
      try {
        await mkdir(join(workspace.root, LEGACY_LOCAL_PATHS.roles), {
          recursive: true,
        });
        const refused = await cliE2eRun(['buyer', ...words], {
          cwd: workspace.root,
          env: cliE2eEnvironment({
            ...workspace.environment,
            GYBLOS_HOME: join(workspace.root, 'missing'),
          }),
        });
        assert.equal(refused.code, 1);
        assert.doesNotMatch(refused.stderr, UNSAFE, words.join(' '));
      } finally {
        await workspace.close();
      }
    }
  },
);
