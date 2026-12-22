import assert from 'node:assert/strict';
import { test } from 'node:test';

import { CLI_E2E } from '../support/cli-e2e-constants';
import { cliE2eAccepted, cliE2eRefused } from '../support/cli-e2e-document';
import { cliE2eHost } from '../support/cli-e2e-host';
import { cliE2eRun, type CliE2eOutcome } from '../support/cli-e2e-process';
import {
  cliE2eSellerAccount,
  withCliE2eSellerAccount,
  type CliE2eAccountOptions,
  type CliE2eSellerAccount,
} from '../support/cli-e2e-seller-account';
import { CLI_E2E_OFFERS } from '../support/cli-e2e-setup';
import { listing } from '../support/fake-openai';
import { NATIVE_CAPABILITY } from '../support/native-runtime';

const CASE = { timeout: CLI_E2E.caseMs };
const NATIVE_CASE = { ...CASE, skip: NATIVE_CAPABILITY.transportSkip };
const DOCTOR = ['doctor'];

function ready(outcome: CliE2eOutcome) {
  assert.equal(outcome.code, 0, outcome.stdout);
  assert.equal(outcome.stderr, '');
  assert.doesNotMatch(outcome.stdout, /^ {2}(?:FAIL|WARN) /m);
  assert.match(outcome.stdout, /^Result: READY$/m);
}

async function notReady(
  seller: CliE2eSellerAccount,
  failure: RegExp,
  args: readonly string[] = [],
  failures = 1,
) {
  const text = await seller.run([...DOCTOR, ...args]);
  assert.equal(text.code, 1, text.stdout);
  assert.equal(text.stderr, '');
  assert.match(text.stdout, failure);
  assert.ok(
    text.stdout.endsWith(`Result: NOT READY (${failures} failure(s))\n`),
    text.stdout,
  );
  const json = await seller.run([...DOCTOR, ...args, '--json']);
  assert.equal(json.code, 1);
  assert.equal(json.stderr, '');
  const document: unknown = JSON.parse(json.stdout);
  assert.ok(JSON.stringify(document).includes('"ok":true'));
  assert.ok(JSON.stringify(document).includes('"ready":false'));
  const [, check, code] =
    /^ {2}FAIL {2}(\w+)(?:\[\d+\])? +([A-Z_]+)/m.exec(text.stdout) ?? [];
  assert.ok(check && code);
  assert.ok(
    JSON.stringify(document).includes(
      `"status":"FAIL","check":"${check}","code":"${code}"`,
    ),
    json.stdout,
  );
}

void test(
  'doctor says READY for a seller with keys, a configuration and its engine, on both networks',
  CASE,
  async () => {
    for (const network of ['mainnet', 'devnet'] as const)
      await withCliE2eSellerAccount(
        async (seller) => {
          ready(
            await cliE2eRun(['doctor'], {
              cwd: seller.home.root,
              env: seller.env,
            }),
          );
          const online = await seller.run([...DOCTOR, '--online']);
          ready(online);
          assert.match(online.stdout, /^ {2}OK {4}clock$/m);
          const { nodeId, owner } = await seller.role();
          assert.match(
            online.stdout,
            new RegExp(`^ {2}nodeId {2}${nodeId}$`, 'm'),
          );
          assert.match(
            online.stdout,
            new RegExp(`^ {2}owner {3}${owner}$`, 'm'),
          );
          const data = JSON.stringify(
            cliE2eAccepted(await seller.run([...DOCTOR, '--online', '--json'])),
          );
          assert.ok(data.startsWith('{"ready":true,'), data);
        },
        { network },
      );
  },
);

const ENGINES: readonly [string, CliE2eAccountOptions, RegExp][] = [
  [
    'does not have the model',
    { models: listing(['other/model']) },
    /^ {2}FAIL {2}engine\[1\] +ENGINE_UNAVAILABLE .*check upstream_model is listed$/m,
  ],
  [
    'refuses the key',
    {
      models: (response) => {
        response.writeHead(401).end('{}');
      },
    },
    /^ {2}FAIL {2}engine\[1\] +ENGINE_AUTH_FAILED +the engine refused the API key; check the variable named by api_key_env$/m,
  ],
  [
    'never answers',
    { models: () => undefined },
    /^ {2}FAIL {2}engine\[1\] +ENGINE_TIMEOUT +the engine at the offer URL did not answer in time; check that it is running$/m,
  ],
];
for (const [name, options, failure] of ENGINES)
  void test(`doctor explains an engine that ${name}`, CASE, () =>
    withCliE2eSellerAccount((seller) => notReady(seller, failure), options),
  );

void test(
  'doctor explains an engine that is off, a missing API key and a configuration it cannot use',
  CASE,
  async () => {
    const seller = await cliE2eSellerAccount();
    try {
      await seller.writeConfig(
        seller.configText.replace(
          'context_tokens',
          'api_key_env = "SYNTHETIC_PROVIDER_KEY", context_tokens',
        ),
      );
      await notReady(
        seller,
        /^ {2}FAIL {2}config +SELLER_OFFER_API_KEY_MISSING /m,
        [],
        2,
      );
      ready(
        await seller.run(DOCTOR, { env: { SYNTHETIC_PROVIDER_KEY: 'key' } }),
      );
      await seller.writeConfig('version = 9\n');
      await notReady(
        seller,
        /^ {2}FAIL {2}config +NODE_CONFIG_INVALID /m,
        [],
        2,
      );
      await seller.writeConfig(seller.configText);
      await seller.engine.close();
      await notReady(
        seller,
        /^ {2}FAIL {2}engine\[1\] +ENGINE_UNAVAILABLE +start the engine at the offer URL /m,
      );
      for (const args of [
        [...DOCTOR, 'extra'],
        [...DOCTOR, '--fix'],
      ]) {
        const refused = await seller.run(args);
        assert.equal(refused.code, 1);
        assert.equal(refused.stdout, '');
        assert.match(
          refused.stderr,
          /^ {2}gyblos doctor \[--online\] \[--json\]/m,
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

void test(
  'doctor --online tells a paid seller without SOL to fund its fee payer, and warns when the RPC does not answer',
  CASE,
  async () => {
    const seller = await cliE2eSellerAccount({ offer: CLI_E2E_OFFERS.PAID });
    try {
      await notReady(
        seller,
        /^ {2}FAIL {2}payments +FEE_PAYER_UNFUNDED +the fee payer has under 0\.01 SOL: send it about 0\.05 SOL; /m,
        ['--online'],
      );
      for (const method of [
        'getGenesisHash',
        'getBalance',
        'getAccountInfo',
        'getMultipleAccounts',
      ])
        seller.rpc.state.failingMethods.add(method);
      const unchecked = await seller.run([...DOCTOR, '--online']);
      assert.equal(unchecked.code, 0, unchecked.stdout);
      assert.match(
        unchecked.stdout,
        /^ {2}WARN {2}payments +PAYMENT_ACCOUNTS_UNCHECKED +\S/m,
      );
    } finally {
      await seller.close();
    }
  },
);

void test(
  'doctor --online says READY for a paid seller while it is selling',
  NATIVE_CASE,
  async () => {
    const host = await cliE2eHost();
    try {
      const seller = await host.seller();
      const online = await seller.run([...DOCTOR, '--online']);
      ready(online);
      assert.match(online.stdout, /^ {2}OK {4}payments$/m);
    } finally {
      await host.close();
    }
  },
);
