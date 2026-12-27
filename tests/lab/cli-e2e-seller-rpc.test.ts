import assert from 'node:assert/strict';
import { test } from 'node:test';

import { DEVNET_GENESIS } from '@gyblos/config';
import { SOLANA_CHAINS } from '@gyblos/config/chain';

import { CLI_E2E } from '../support/cli-e2e-constants';
import {
  cliE2eAccepted,
  cliE2eOneLine,
  cliE2eRefused,
} from '../support/cli-e2e-document';
import {
  cliE2eSellerAccount,
  withCliE2eSellerAccount,
} from '../support/cli-e2e-seller-account';

const CASE = { timeout: CLI_E2E.caseMs };
const KEY = 'synthetic-provider-key';
const PUBLIC_RPC = SOLANA_CHAINS.mainnet.rpcUrl;

void test(
  'seller rpc shows, changes and resets the RPC without ever printing the key in its address',
  CASE,
  async () => {
    const seller = await cliE2eSellerAccount();
    try {
      const shown = await seller.run(['seller', 'rpc']);
      assert.equal(shown.code, 0, shown.stderr);
      assert.equal(shown.stdout, `This seller uses ${seller.rpc.url}.\n`);
      assert.deepEqual(
        cliE2eAccepted(await seller.run(['seller', 'rpc', '--json'])),
        { network: 'mainnet', rpc: seller.rpc.url, public: false },
      );
      const chosen = `${seller.rpc.indexUrl}/?api-key=${KEY}`;
      const asked = await seller.run(['seller', 'rpc', 'set'], {
        answers: [chosen],
      });
      assert.equal(asked.code, 0, asked.stderr);
      assert.match(asked.stdout, /^Solana mainnet RPC URL: Saved: /);
      assert.match(asked.stdout, /^Restart the seller to use it: /m);
      assert.equal((await seller.role()).rpcUrl, chosen);
      const again = await seller.run(['seller', 'rpc']);
      const listed = await seller.run(['seller', 'rpc', '--json']);
      cliE2eAccepted(listed);
      const keyed = await seller.run(['seller', 'rpc', 'set', '--json'], {
        env: { GYBLOS_RPC_URL: `${seller.rpc.url}/?api-key=${KEY}` },
      });
      cliE2eAccepted(keyed);
      assert.ok((await seller.role()).rpcUrl.endsWith(KEY));
      for (const output of [asked, again, listed, keyed])
        assert.equal((output.stdout + output.stderr).includes(KEY), false);
      const scripted = await seller.run(['seller', 'rpc', 'set']);
      assert.equal(scripted.code, 0, scripted.stderr);
      assert.match(scripted.stdout, /^Using GYBLOS_RPC_URL\.\nSaved: /);
      assert.equal((await seller.role()).rpcUrl, seller.rpc.url);
      const reset = await seller.run(['seller', 'rpc', 'reset']);
      assert.equal(reset.code, 0, reset.stderr);
      assert.match(
        reset.stdout,
        new RegExp(`^Saved: this seller now uses ${PUBLIC_RPC}\\.$`, 'm'),
      );
      assert.equal((await seller.role()).rpcUrl, PUBLIC_RPC);
      assert.deepEqual(
        cliE2eAccepted(await seller.run(['seller', 'rpc', 'reset', '--json'])),
        { network: 'mainnet', rpc: PUBLIC_RPC, saved: true, restart: true },
      );
      assert.deepEqual(
        cliE2eAccepted(await seller.run(['seller', 'rpc', 'set', '--json'])),
        { network: 'mainnet', rpc: seller.rpc.url, saved: true, restart: true },
      );
    } finally {
      await seller.close();
    }
  },
);

void test(
  'seller rpc set refuses an address it cannot trust and keeps the saved one',
  CASE,
  async () => {
    const seller = await cliE2eSellerAccount();
    try {
      const saved = (await seller.role()).rpcUrl;
      const unsafe =
        'gyblos seller rpc: not an https URL (http only on this computer); nothing was changed.';
      for (const url of ['nope', `http://example.com/?api-key=${KEY}`]) {
        const env = { GYBLOS_RPC_URL: url };
        cliE2eOneLine(
          await seller.run(['seller', 'rpc', 'set'], { env }),
          unsafe,
        );
        const document = cliE2eRefused(
          await seller.run(['seller', 'rpc', 'set', '--json'], { env }),
          { code: 'CLI_USAGE', detail: 'RPC_INVALID_URL' },
        );
        assert.equal(document.message, unsafe);
      }
      cliE2eOneLine(
        await seller.run(['seller', 'rpc', 'set'], { answers: [''] }),
        unsafe,
      );
      const silent = {
        env: { GYBLOS_RPC_URL: `${seller.unreachable}/?api-key=${KEY}` },
      };
      for (const args of [[], ['--json']]) {
        const refused = await seller.run(
          ['seller', 'rpc', 'set', ...args],
          silent,
        );
        assert.equal(refused.code, 1);
        assert.match(
          refused.stdout + refused.stderr,
          new RegExp(
            `gyblos seller rpc: ${seller.unreachable}\\S* .*did not answer as Solana mainnet; nothing was changed\\.`,
          ),
        );
        assert.equal((refused.stdout + refused.stderr).includes(KEY), false);
      }
      seller.rpc.indexState.genesisHash = DEVNET_GENESIS;
      cliE2eRefused(
        await seller.run(['seller', 'rpc', 'set', '--json'], {
          env: { GYBLOS_RPC_URL: seller.rpc.indexUrl },
        }),
        { code: 'CLI_REMOTE_FAILED', detail: 'RPC_NETWORK_MISMATCH' },
      );
      cliE2eOneLine(
        await seller.run(['seller', 'rpc', 'set']),
        /^gyblos seller rpc set: GYBLOS_RPC_URL already uses this seller's RPC; run it on a terminal /,
      );
      assert.equal((await seller.role()).rpcUrl, saved);
    } finally {
      await seller.close();
    }
  },
);

void test(
  'seller rpc refuses extra words and unknown options, and says when no seller is set up',
  CASE,
  async () => {
    await withCliE2eSellerAccount(async (seller) => {
      const saved = (await seller.role()).rpcUrl;
      for (const args of [
        ['show'],
        ['--force'],
        ['set', 'now'],
        ['reset', 'x'],
      ]) {
        const refused = await seller.run(['seller', 'rpc', ...args]);
        assert.equal(refused.code, 1);
        assert.equal(refused.stdout, '');
        assert.match(refused.stderr, /^Usage: gyblos seller rpc {2}/);
        cliE2eRefused(await seller.run(['seller', 'rpc', ...args, '--json']), {
          code: 'CLI_USAGE',
        });
      }
      assert.equal((await seller.role()).rpcUrl, saved);
    });
    await withCliE2eSellerAccount(
      async (seller) => {
        for (const args of [[], ['set'], ['reset']]) {
          cliE2eOneLine(
            await seller.run(['seller', 'rpc', ...args]),
            /^gyblos seller rpc: no seller is set up in this home; /,
          );
          cliE2eRefused(
            await seller.run(['seller', 'rpc', ...args, '--json']),
            { code: 'CLI_CONFIG_MISSING', detail: 'SELLER_ROLE_MISSING' },
          );
        }
      },
      { setup: false },
    );
  },
);
