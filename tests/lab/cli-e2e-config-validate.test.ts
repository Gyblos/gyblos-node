import assert from 'node:assert/strict';
import { writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { test } from 'node:test';

import { CLI_E2E } from '../support/cli-e2e-constants';
import { cliE2eAccepted, cliE2eRefused } from '../support/cli-e2e-document';
import { cliE2eRun } from '../support/cli-e2e-process';
import {
  cliE2eSellerAccount,
  type CliE2eSellerAccount,
} from '../support/cli-e2e-seller-account';

const CASE = { timeout: CLI_E2E.caseMs };
const VALIDATE = ['config', 'validate'];
const SECRET = 'synthetic-secret-value';

async function invalid(
  seller: CliE2eSellerAccount,
  file: string,
  issues: readonly RegExp[],
  args: readonly string[] = [],
) {
  const text = await seller.run([...VALIDATE, ...args]);
  assert.equal(text.code, 1, text.stdout);
  assert.equal(text.stdout, '');
  const [heading, ...rows] = text.stderr.trimEnd().split('\n');
  assert.equal(heading, `${file}: INVALID (${issues.length} issue(s))`);
  assert.equal(rows.length, issues.length, text.stderr);
  issues.forEach((issue, index) => assert.match(rows[index]!, issue));
  const document = cliE2eRefused(
    await seller.run([...VALIDATE, ...args, '--json']),
    { code: 'CLI_CONFIG_INVALID' },
  );
  assert.equal(
    document.message,
    `the configuration file is invalid (${issues.length} issue(s))`,
  );
  const reported = JSON.stringify(document.detail);
  for (const row of rows)
    assert.ok(reported.includes(`"code":"${row.trim().split(' ')[0]}"`), row);
  assert.ok(!`${text.stderr}${JSON.stringify(document)}`.includes(SECRET));
}

void test(
  'config validate accepts the seller file, prints where each setting comes from and never a value of the environment',
  CASE,
  async () => {
    const seller = await cliE2eSellerAccount();
    try {
      const env = { ...seller.env, GYBLOS_RELAY_TOKEN: SECRET };
      const valid = await cliE2eRun(['config', 'validate'], {
        cwd: seller.home.root,
        env,
      });
      assert.equal(valid.code, 0, valid.stderr);
      assert.equal(valid.stderr, '');
      assert.ok(
        valid.stdout.startsWith(`${seller.configPath}: OK (version 1)\n`),
      );
      assert.match(
        valid.stdout,
        /^ {2}network +mainnet {2}\(file node\.network\)$/m,
      );
      assert.match(
        valid.stdout,
        /^ {2}rpcUrl +<from GYBLOS_RPC_URL> {2}\(env GYBLOS_RPC_URL\)$/m,
      );
      assert.match(
        valid.stdout,
        /^ {2}relays\.relay_token_env GYBLOS_RELAY_TOKEN {2}set$/m,
      );
      assert.ok(!valid.stdout.includes(SECRET));
      const data = JSON.stringify(
        cliE2eAccepted(
          await seller.run([...VALIDATE, '--json'], {
            env: { GYBLOS_RELAY_TOKEN: SECRET },
          }),
        ),
      );
      assert.ok(!data.includes(SECRET));
      assert.ok(data.includes('"kind":"free"'), data);
      await seller.writeConfig(
        seller.configText.replace(
          '[discovery]',
          `rpc_url = "https://rpc.example.com/${SECRET}?api-key=${SECRET}"\n[discovery]`,
        ),
      );
      for (const args of [[], ['--json']]) {
        const keyed = await cliE2eRun([...VALIDATE, ...args], {
          cwd: seller.home.root,
          env: { ...seller.env, GYBLOS_RPC_URL: undefined },
        });
        const printed = keyed.stdout + keyed.stderr;
        assert.equal(keyed.code, 1, printed);
        assert.match(printed, /INLINE_SECRET/);
        assert.match(printed, /node\.rpc_url/);
        assert.equal(printed.includes(SECRET), false);
      }
      const other = join(seller.home.root, 'other.toml');
      await writeFile(other, seller.configText);
      const named = await seller.run([...VALIDATE, '--config', 'other.toml']);
      assert.equal(named.code, 0, named.stderr);
      assert.ok(named.stdout.startsWith(`${other}: OK (version 1)\n`));
    } finally {
      await seller.close();
    }
  },
);

void test(
  'config validate names each wrong setting and refuses a missing, damaged or newer file',
  CASE,
  async () => {
    const seller = await cliE2eSellerAccount();
    try {
      await invalid(
        seller,
        join(seller.home.root, 'missing.toml'),
        [/^ {2}FILE_NOT_FOUND +\(file\)$/],
        ['--config', 'missing.toml'],
      );
      for (const [text, issues] of [
        [`version = "${SECRET}`, [/^ {2}TOML_SYNTAX +\(file\) line 1 /]],
        [
          'version = 9\n',
          [/^ {2}UNSUPPORTED_VERSION +version$/, /^ {2}MISSING_KEY +node$/],
        ],
        [
          `${seller.configText}[surprise]\nvalue = "${SECRET}"\n`,
          [/^ {2}UNKNOWN_KEY +surprise$/],
        ],
        [
          seller.configText.replace('"mainnet"', `"${SECRET}"`),
          [/^ {2}[A-Z_]+ +node\.network\b/],
        ],
      ] as const) {
        await seller.writeConfig(text);
        await invalid(seller, seller.configPath, issues);
      }
    } finally {
      await seller.close();
    }
  },
);

void test(
  'config validate refuses extra words, unknown options and a --config without a file',
  CASE,
  async () => {
    const seller = await cliE2eSellerAccount();
    try {
      for (const args of [
        ['config'],
        ['config', 'check'],
        [...VALIDATE, 'extra'],
        [...VALIDATE, '--strict'],
        [...VALIDATE, '--config'],
      ]) {
        const refused = await seller.run(args);
        assert.equal(refused.code, 1, args.join(' '));
        assert.equal(refused.stdout, '');
        assert.match(
          refused.stderr,
          /^ {2}gyblos config validate \[--config <path>\] \[--json\]$/m,
        );
        cliE2eRefused(await seller.run([...args, '--json']), {
          code: 'CLI_USAGE',
        });
      }
    } finally {
      await seller.close();
    }
  },
);
