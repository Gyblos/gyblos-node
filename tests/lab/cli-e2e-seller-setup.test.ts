import assert from 'node:assert/strict';
import { chmod, readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { test } from 'node:test';

import {
  DEVNET_USDC,
  FILE_MODES,
  LOCALHOST,
  MAINNET_USDC,
  ROLE_FILES,
  rolePathIn,
} from '@gyblos/config';
import { SOLANA_NETWORKS } from '@gyblos/config/network';
import {
  createAcceptanceWorkspace,
  type AcceptanceWorkspace,
} from '@gyblos/lab-harness/acceptance/workspace';
import { P2P_ROLES } from '@gyblos/protocol/constants';

import { CLI_E2E } from '../support/cli-e2e-constants';
import { cliE2eHost } from '../support/cli-e2e-host';
import {
  cliE2eEnvironment,
  cliE2eRun,
  type CliE2eOutcome,
} from '../support/cli-e2e-process';
import {
  CLI_E2E_OFFERS,
  CLI_E2E_PRICES,
  cliE2eSellerConfig,
} from '../support/cli-e2e-setup';
import { NATIVE_CAPABILITY } from '../support/native-runtime';

const NATIVE_CASE = {
  skip: NATIVE_CAPABILITY.transportSkip,
  timeout: CLI_E2E.caseMs,
};
const POSIX_CASE = {
  ...NATIVE_CASE,
  skip:
    NATIVE_CASE.skip ||
    (process.platform === 'win32' && 'folder modes are POSIX only'),
};
const READ_ONLY = 0o500;
const SETUP = ['setup', '--role', P2P_ROLES.SELLER, '--mint'];

async function sellerHome(use: (home: SellerHome) => Promise<void>) {
  const workspace = await createAcceptanceWorkspace();
  const config = join(workspace.root, 'config.toml');
  const env = cliE2eEnvironment({
    ...workspace.environment,
    HOME: workspace.root,
    GYBLOS_CONFIG: config,
  });
  try {
    await writeFile(
      config,
      cliE2eSellerConfig(
        SOLANA_NETWORKS.MAINNET,
        `http://${LOCALHOST}:9/v1`,
        `http://${LOCALHOST}:9/v1`,
        CLI_E2E_OFFERS.FREE,
        CLI_E2E_PRICES.LOW,
      ),
      { mode: FILE_MODES.privateFile },
    );
    await use({
      ...workspace,
      run: (args) => cliE2eRun(args, { cwd: workspace.root, env }),
    });
  } finally {
    await workspace.close();
  }
}
interface SellerHome extends AcceptanceWorkspace {
  run(args: readonly string[]): Promise<CliE2eOutcome>;
}

function refusedInOneLine(
  outcome: CliE2eOutcome,
  root: string,
  expected: RegExp,
) {
  assert.equal(outcome.code, 1, outcome.stderr);
  assert.equal(outcome.stdout, '');
  assert.match(outcome.stderr, expected);
  assert.equal(outcome.stderr.trimEnd().split('\n').length, 1, outcome.stderr);
  assert.equal(outcome.stderr.includes(root), false, outcome.stderr);
}

const roleText = (home: SellerHome) =>
  readFile(
    rolePathIn(home.environment, P2P_ROLES.SELLER, ROLE_FILES.roleConfig),
    'utf8',
  );

void test(
  'gyblos setup refuses missing and bad values in one line and creates nothing',
  NATIVE_CASE,
  () =>
    sellerHome(async (home) => {
      const missing =
        /^gyblos setup: Specify --role buyer\|seller and --mint; nothing else is needed\.$/m;
      for (const args of [
        ['setup'],
        ['setup', '--role', P2P_ROLES.SELLER],
        ['setup', '--mint', MAINNET_USDC],
        ['setup', '--role', 'validator', '--mint', MAINNET_USDC],
      ])
        refusedInOneLine(await home.run(args), home.root, missing);
      refusedInOneLine(
        await home.run([...SETUP, 'MINT']),
        home.root,
        /^gyblos setup: --mint is not a valid Solana address\.$/m,
      );
      refusedInOneLine(
        await home.run([...SETUP, MAINNET_USDC, '--pay-to', MAINNET_USDC]),
        home.root,
        /^gyblos setup: --buyer and --pay-to are no longer used: /m,
      );
      await assert.rejects(roleText(home), { code: 'ENOENT' });
    }),
);

void test(
  'gyblos setup twice keeps the same identity, and another mint is refused in one line',
  NATIVE_CASE,
  () =>
    sellerHome(async (home) => {
      const first = await home.run([...SETUP, MAINNET_USDC]);
      assert.equal(first.code, 0, first.stderr);
      const saved = await roleText(home);
      const again = await home.run([...SETUP, MAINNET_USDC]);
      assert.equal(again.code, 0, again.stderr);
      assert.equal(again.stdout, first.stdout);
      assert.equal(await roleText(home), saved);
      refusedInOneLine(
        await home.run([...SETUP, DEVNET_USDC]),
        home.root,
        /^gyblos setup: Existing role configuration does not match; keys preserved\. A different mint needs a new GYBLOS_HOME\.$/m,
      );
      assert.equal(await roleText(home), saved);
    }),
);

void test(
  'gyblos seller start before setup says which command creates the keys, and that command works',
  NATIVE_CASE,
  () =>
    sellerHome(async (home) => {
      const refused = await home.run(['seller', 'start']);
      refusedInOneLine(
        refused,
        home.root,
        /^gyblos seller: startup failed: SELLER_ROLE_MISSING \(this seller has no keys yet: run `pnpm gyblos doctor`, which prints the setup command\)$/m,
      );
      const doctor = await home.run(['doctor']);
      assert.equal(doctor.code, 1);
      const command =
        /FAIL\s+role\s+ROLE_MISSING\s+run `pnpm gyblos ([^`]+)`/.exec(
          doctor.stdout,
        )?.[1];
      assert.ok(command, doctor.stdout);
      assert.deepEqual(command.split(' '), [...SETUP, MAINNET_USDC]);
      const setup = await home.run(command.split(' '));
      assert.equal(setup.code, 0, setup.stderr);
      assert.match((await home.run(['doctor'])).stdout, /OK\s+role\b/);
    }),
);

void test(
  'every seller command without keys names gyblos doctor as the next step, as text and as one document',
  NATIVE_CASE,
  () =>
    sellerHome(async (home) => {
      const text =
        'no usable seller role in this home; `pnpm gyblos doctor` explains why';
      for (const args of [
        ['seller', 'status'],
        ['seller', 'register'],
        ['seller', 'name', '--status'],
        ['seller', 'verify', 'github', '--status'],
      ]) {
        const shown = await home.run(args);
        refusedInOneLine(shown, home.root, /^SELLER_ROLE_MISSING: /);
        assert.equal(shown.stderr, `SELLER_ROLE_MISSING: ${text}\n`);
        const json = await home.run([...args, '--json']);
        assert.equal(json.code, 1);
        assert.equal(json.stderr, '');
        const document: unknown = JSON.parse(json.stdout);
        assert.ok(typeof document === 'object' && document !== null);
        assert.deepEqual(
          { ...document, message: undefined },
          {
            ok: false,
            version: 1,
            code: 'CLI_CONFIG_MISSING',
            message: undefined,
            remediation:
              'Run `gyblos doctor`: it prints the command this seller needs next.',
            detail: { code: 'SELLER_ROLE_MISSING' },
          },
          args.join(' '),
        );
      }
      const minted = await home.run([
        'seller',
        'promo',
        'mint',
        '1',
        '500',
        '1',
      ]);
      refusedInOneLine(minted, home.root, /^SELLER_ROLE_MISSING: /);
      assert.equal(minted.stderr, `SELLER_ROLE_MISSING: ${text}\n`);
    }),
);

void test(
  'restarting a service that is not installed names the command that installs it',
  NATIVE_CASE,
  () =>
    sellerHome(async (home) => {
      const json = await home.run(['seller', 'service', 'restart', '--json']);
      assert.equal(json.code, 1);
      assert.match(json.stdout, /"code": "SERVICE_NOT_INSTALLED"/);
      assert.match(
        json.stdout,
        /"remediation": "Install it first with `gyblos seller service install`\."/,
      );
    }),
);

void test(
  'gyblos setup and seller start say that the seller folder cannot be written',
  POSIX_CASE,
  () =>
    sellerHome(async (home) => {
      const folder = rolePathIn(
        home.environment,
        P2P_ROLES.SELLER,
        ROLE_FILES.roleConfig,
      ).replace(/\/[^/]+$/, '');
      await chmod(folder, READ_ONLY);
      try {
        refusedInOneLine(
          await home.run([...SETUP, MAINNET_USDC]),
          home.root,
          /^gyblos setup: this account cannot use the Gyblos home folder \(EACCES\); check that it belongs to this account$/m,
        );
        refusedInOneLine(
          await home.run(['seller', 'start']),
          home.root,
          /^gyblos seller: startup failed: this account cannot use the Gyblos home folder \(EACCES\); check that it belongs to this account$/m,
        );
      } finally {
        await chmod(folder, FILE_MODES.privateDirectory);
      }
    }),
);

void test(
  'gyblos tokenizer says that the download failed, as text and as one document',
  NATIVE_CASE,
  () =>
    sellerHome(async (home) => {
      const text = await home.run(['tokenizer']);
      assert.equal(text.code, 1);
      assert.equal(text.stdout, '');
      assert.match(
        text.stderr,
        /^gyblos tokenizer: TOKENIZER_DOWNLOAD_FAILED: the pinned tokenizer could not be downloaded; check the connection and run it again$/m,
      );
      assert.doesNotMatch(text.stderr, /^ {4}at /m);
      const json = await home.run(['tokenizer', '--json']);
      assert.equal(json.code, 1);
      assert.deepEqual(JSON.parse(json.stdout), {
        ok: false,
        version: 1,
        code: 'CLI_REMOTE_FAILED',
        message:
          'the pinned tokenizer could not be downloaded; check the connection and run it again',
        remediation: 'Check the network and the configured endpoint.',
        detail: { code: 'TOKENIZER_DOWNLOAD_FAILED' },
      });
    }),
);

void test(
  'a second gyblos seller start on the home of a running paid seller is refused in one line and the first one keeps answering',
  NATIVE_CASE,
  async () => {
    const host = await cliE2eHost();
    try {
      const seller = await host.seller();
      const env = { ...seller.env };
      delete env.GYBLOS_IROH_BIND;
      const second = await cliE2eRun(['seller', 'start'], {
        cwd: seller.home.root,
        env,
      });
      refusedInOneLine(
        second,
        seller.home.root,
        /^gyblos seller: startup failed: PAYMENT_SESSION_UNAVAILABLE \(the payment records of this seller are in use or cannot be opened: stop any other seller that uses this home and start again; never delete them\)$/m,
      );
      assert.equal(seller.current().finished(), undefined);
      const buyer = await host.buyer([seller]);
      await buyer.start();
      const answer = await buyer.ask('synthetic question after the refusal');
      assert.equal(answer.execution, 'paid');
      assert.equal(seller.generations(), 1);
    } finally {
      await host.close();
    }
  },
);
