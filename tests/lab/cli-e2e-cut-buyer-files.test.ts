import assert from 'node:assert/strict';
import { mkdtemp, readdir, readFile, rename, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { test } from 'node:test';

import { PAID_BUYER } from '@gyblos/buyer/constants';
import { ROLE_FILES, rolePathIn } from '@gyblos/config';
import { P2P_ROLES } from '@gyblos/protocol/constants';
import { acquireProcessLock } from '@gyblos/runtime/private-file';

import { fastChain } from '../support/cli-e2e-chain-pace';
import { CLI_E2E, CLI_E2E_ENV } from '../support/cli-e2e-constants';
import { cliE2eHost } from '../support/cli-e2e-host';
import { killAfterLink } from '../support/cli-e2e-kill-write';
import { cliE2eStart } from '../support/cli-e2e-process';
import { cliE2eBuyerInitAnswers } from '../support/cli-e2e-setup';
import { NATIVE_CAPABILITY } from '../support/native-runtime';

const { tokenFile } = PAID_BUYER;
const RELEASED = `${tokenFile}.0123456789abcdef.tmp`;

for (const [version, leftover] of [
  ['this version', undefined],
  ['beta.20 or beta.21', RELEASED],
] as const)
  void test(
    `a buyer of ${version} that dies as it creates its endpoint token starts again with the same token`,
    { skip: NATIVE_CAPABILITY.transportSkip, timeout: CLI_E2E.caseMs },
    async () => {
      const directory = await mkdtemp(join(tmpdir(), 'gyblos-cli-e2e-link-'));
      const plan = join(directory, 'write');
      const host = await cliE2eHost({ [CLI_E2E_ENV.killWrite]: plan });
      fastChain(host.chain);
      try {
        const buyer = await host.buyer([await host.seller()]);
        const { environment } = buyer.home;
        const path = rolePathIn(environment, P2P_ROLES.BUYER, tokenFile);
        const names = async () =>
          (await readdir(dirname(path))).filter((name) =>
            name.startsWith(tokenFile),
          );
        killAfterLink(plan, P2P_ROLES.BUYER, tokenFile);
        await assert.rejects(buyer.start());
        const { signal } = await buyer.current().exited;
        assert.equal(signal, 'SIGKILL');
        const created = await readFile(path, 'utf8');
        const left = (await names()).filter((name) => name !== tokenFile);
        assert.equal(left.length, 1);
        if (leftover)
          await rename(
            join(dirname(path), left[0]!),
            join(dirname(path), leftover),
          );
        await buyer.start();
        const reply = await buyer.ask('synthetic question');
        assert.equal(reply.execution, 'paid', JSON.stringify(reply));
        assert.ok((await buyer.token()) === created, 'the token changed');
        assert.deepEqual(await names(), [tokenFile]);
      } finally {
        await host.close();
        await rm(directory, { recursive: true, force: true });
      }
    },
  );

void test(
  'a buyer whose setup dies as it creates its settings starts with the same settings',
  { skip: NATIVE_CAPABILITY.transportSkip, timeout: CLI_E2E.caseMs },
  async () => {
    const directory = await mkdtemp(join(tmpdir(), 'gyblos-cli-e2e-link-'));
    const plan = join(directory, 'write');
    const host = await cliE2eHost({ [CLI_E2E_ENV.killWrite]: plan });
    try {
      const seller = await host.seller();
      const buyer = await host.buyer([seller]);
      const { configPath, env, home } = buyer;
      const names = async () =>
        (await readdir(dirname(configPath))).filter((name) =>
          name.startsWith(ROLE_FILES.buyerConfig),
        );
      await rm(configPath);
      killAfterLink(plan, P2P_ROLES.BUYER, ROLE_FILES.buyerConfig);
      const setup = cliE2eStart(
        ['buyer', 'init', '--advanced', '--network', 'mainnet'],
        {
          cwd: home.root,
          env,
          answers: cliE2eBuyerInitAnswers(
            seller.role,
            host.index.baseUrl,
            host.registry.url,
          ),
        },
      );
      const { signal } = await setup.exited;
      assert.equal(signal, 'SIGKILL');
      const created = await readFile(configPath, 'utf8');
      assert.equal((await names()).length, 2);
      const held = await acquireProcessLock(
        rolePathIn(home.environment, P2P_ROLES.BUYER, ROLE_FILES.buyerInitLock),
      );
      try {
        await assert.rejects(buyer.start(), /config\.toml is not valid/);
        assert.equal((await names()).length, 2);
      } finally {
        await held.release();
      }
      await buyer.start();
      assert.deepEqual(await names(), [ROLE_FILES.buyerConfig]);
      assert.equal(await readFile(configPath, 'utf8'), created);
    } finally {
      await host.close();
      await rm(directory, { recursive: true, force: true });
    }
  },
);
