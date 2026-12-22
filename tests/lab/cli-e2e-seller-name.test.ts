import assert from 'node:assert/strict';
import { test } from 'node:test';

import { CLI_E2E } from '../support/cli-e2e-constants';
import {
  cliE2eAccepted,
  cliE2eOneLine,
  cliE2eRefused,
} from '../support/cli-e2e-document';
import { cliE2eSellerAccount } from '../support/cli-e2e-seller-account';

const CASE = { timeout: CLI_E2E.caseMs };
const NAME = 'Casa del Sur 7';
const FIELDS = ['cleared', 'held', 'index', 'name', 'nodeId'];

function fields(value: unknown) {
  assert.ok(typeof value === 'object' && value !== null);
  return Object.fromEntries(
    Object.entries(value).filter(([key]) => FIELDS.includes(key)),
  );
}

void test(
  'seller name sets, shows, replaces and clears the public name the index holds',
  CASE,
  async () => {
    const seller = await cliE2eSellerAccount();
    try {
      const { nodeId } = await seller.role();
      const host = new URL(seller.index.origin).host;
      cliE2eOneLine(
        await seller.run(['seller', 'name', NAME]),
        /^The index does not know this seller yet\. Register it with `pnpm gyblos seller register`, .* \[DISCOVERY_UNKNOWN_NODE\]$/m,
      );
      seller.rpc.fund();
      const registered = await seller.run(['seller', 'register'], {
        answers: ['yes'],
      });
      assert.equal(registered.code, 0, registered.stderr);
      const none = await seller.run(['seller', 'name', '--status']);
      assert.equal(none.code, 0, none.stderr);
      assert.equal(
        none.stdout,
        `No public name for seller ${nodeId} in the index at ${host}.\n`,
      );
      const set = await seller.run(['seller', 'name', NAME]);
      assert.equal(set.code, 0, set.stderr);
      assert.ok(
        set.stdout.startsWith(
          `Name set: seller ${nodeId} in the index at ${host} shows "${NAME}". `,
        ),
        set.stdout,
      );
      const shown = await seller.run(['seller', 'name', '--status']);
      assert.equal(shown.code, 0, shown.stderr);
      assert.ok(shown.stdout.includes(`: "${NAME}" (set `), shown.stdout);
      assert.deepEqual(
        fields(
          cliE2eAccepted(
            await seller.run(['seller', 'name', 'Other', 'Name', '--json']),
          ),
        ),
        { nodeId, name: 'Other Name', cleared: false, index: host },
      );
      const status = cliE2eAccepted(
        await seller.run(['seller', 'name', '--status', '--json']),
      );
      assert.deepEqual(fields(status), { nodeId, held: false, index: host });
      assert.match(JSON.stringify(status), /"claim":\{"name":"Other Name"/);
      const cleared = await seller.run(['seller', 'name', '--clear']);
      assert.equal(cleared.code, 0, cleared.stderr);
      assert.match(cleared.stdout, /^Name cleared: /);
      assert.match(
        (await seller.run(['seller', 'name', '--status'])).stdout,
        /^No public name for /,
      );
      assert.equal((await seller.run(['seller', 'name', '--clear'])).code, 0);
    } finally {
      await seller.close();
    }
  },
);

void test(
  'seller name refuses a name the index would not show, before contacting it',
  CASE,
  async () => {
    const seller = await cliE2eSellerAccount();
    try {
      for (const [name, code] of [
        ['', 'NAME_INVALID'],
        ['x'.repeat(200), 'NAME_INVALID'],
        ['Good node \u2714', 'NAME_INVALID'],
        ['Gyblos official', 'NAME_RESERVED'],
      ] as const) {
        cliE2eOneLine(
          await seller.run(['seller', 'name', name]),
          new RegExp(`\\[${code}\\]$`, 'm'),
        );
        cliE2eRefused(await seller.run(['seller', 'name', name, '--json']), {
          code: 'CLI_USAGE',
          detail: code,
        });
      }
      for (const args of [
        [],
        ['--clear', '--status'],
        ['--clear', NAME],
        ['--unknown'],
      ]) {
        const refused = await seller.run(['seller', 'name', ...args]);
        assert.equal(refused.code, 1);
        assert.match(refused.stderr, /^Usage: gyblos seller name "<name>"$/m);
        cliE2eRefused(await seller.run(['seller', 'name', ...args, '--json']), {
          code: 'CLI_USAGE',
        });
      }
      assert.deepEqual(seller.index.counts(), {
        reads: 0,
        writes: 0,
        forbidden: 0,
      });
    } finally {
      await seller.close();
    }
  },
);

void test(
  'seller name says when the index is down or the configuration is invalid',
  CASE,
  async () => {
    const seller = await cliE2eSellerAccount();
    try {
      await seller.writeConfig(
        seller.configText.replace(seller.index.baseUrl, seller.unreachable),
      );
      for (const args of [[NAME], ['--clear'], ['--status']]) {
        cliE2eOneLine(
          await seller.run(['seller', 'name', ...args]),
          'The index could not answer. Run the same command again in a few minutes. [DISCOVERY_NETWORK_FAILED]',
        );
        cliE2eRefused(await seller.run(['seller', 'name', ...args, '--json']), {
          code: 'CLI_REMOTE_FAILED',
          detail: 'DISCOVERY_NETWORK_FAILED',
        });
      }
      await seller.writeConfig('version = 1\n[node\n');
      cliE2eOneLine(
        await seller.run(['seller', 'name', NAME]),
        'The configuration is invalid. Run `pnpm gyblos doctor`. [NAME_CONFIG_INVALID]',
      );
    } finally {
      await seller.close();
    }
  },
);
