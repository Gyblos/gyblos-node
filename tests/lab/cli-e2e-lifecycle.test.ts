import assert from 'node:assert/strict';
import { readFile, writeFile } from 'node:fs/promises';
import { test } from 'node:test';

import { FREE_BUYER_CODES, FREE_BUYER_STARTUP } from '@gyblos/buyer/constants';
import { FILE_MODES } from '@gyblos/config';

import { CLI_E2E } from '../support/cli-e2e-constants';
import { cliE2eHost } from '../support/cli-e2e-host';
import { NATIVE_CAPABILITY } from '../support/native-runtime';

void test(
  'SIGINT and SIGTERM stop the seller daemon and the buyer endpoint cleanly, and both start again',
  { skip: NATIVE_CAPABILITY.transportSkip, timeout: CLI_E2E.caseMs },
  async () => {
    const host = await cliE2eHost();
    try {
      const seller = await host.seller();
      const buyer = await host.buyer([seller]);
      await buyer.start();
      assert.equal((await buyer.ask('synthetic question')).execution, 'paid');

      const buyerStopped = await buyer.current().stop('SIGINT');
      assert.deepEqual(
        [buyerStopped.code, buyerStopped.signal, buyerStopped.stderr],
        [0, null, ''],
      );
      const sellerStopped = await seller.current().stop('SIGTERM');
      assert.deepEqual(
        [sellerStopped.code, sellerStopped.signal, sellerStopped.stderr],
        [0, null, ''],
      );
      const [open] = await buyer.pool();
      assert.equal(open?.uncertain, false);
      assert.equal(open?.stored?.snapshot?.state, 'open');

      await seller.start();
      assert.deepEqual(
        await seller
          .status()
          .then((status) =>
            typeof status === 'object' && status !== null && 'status' in status
              ? status.status
              : undefined,
          ),
        'ready',
      );
      await buyer.start();
      const reused = await buyer.ask('synthetic question after both restarts');
      assert.equal(reused.execution, 'paid');
      assert.equal(reused.payment?.cumulativeAtomic, '16');
      assert.equal(reused.payment?.continuation, undefined);
      assert.equal((await buyer.current().stop()).code, 0);
      assert.equal((await seller.current().stop()).code, 0);
      assert.deepEqual(host.chain.errors(), []);
      assert.equal(host.externalBlocked(), false);
    } finally {
      await host.close();
    }
  },
);

void test(
  'a malformed buyer config.toml and a malformed seller config.toml refuse startup with their hint and exit code 1',
  { skip: NATIVE_CAPABILITY.transportSkip, timeout: CLI_E2E.caseMs },
  async () => {
    const host = await cliE2eHost();
    try {
      const seller = await host.seller();
      const buyer = await host.buyer([seller]);
      const valid = await readFile(buyer.configPath, 'utf8');
      await writeFile(buyer.configPath, valid + '\n[channels\n', {
        mode: FILE_MODES.privateFile,
      });
      const buyerRefused = await buyer.run(['buyer', 'start']);
      assert.equal(buyerRefused.code, 1);
      assert.equal(buyerRefused.stdout, '');
      assert.equal(
        buyerRefused.stderr,
        `${FREE_BUYER_CODES.CONFIG} ${FREE_BUYER_STARTUP.SELECTION_INVALID}: the buyer config.toml is not valid; compare it with docs/running-a-node.md "Free v2 buyer endpoint"\n`,
      );
      assert.deepEqual(await buyer.pool(), []);

      assert.equal((await seller.current().stop()).code, 0);
      const config = seller.env.GYBLOS_CONFIG!;
      const sellerValid = await readFile(config, 'utf8');
      await writeFile(config, sellerValid.replace('[[offers]]', '[[offers]'), {
        mode: FILE_MODES.privateFile,
      });
      const sellerRefused = await seller.run(['seller', 'start']);
      assert.equal(sellerRefused.code, 1);
      assert.equal(
        sellerRefused.stderr,
        'gyblos seller: startup failed: NODE_CONFIG_INVALID (run `pnpm gyblos config validate --config <file>` on the GYBLOS_CONFIG file)\n',
      );
      assert.equal(host.chain.sent().length, 1);
      assert.equal(host.externalBlocked(), false);
    } finally {
      await host.close();
    }
  },
);
