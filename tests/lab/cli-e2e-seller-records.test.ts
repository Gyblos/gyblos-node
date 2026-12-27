import assert from 'node:assert/strict';
import { readdir, readFile, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { test } from 'node:test';

import { FILE_MODES, ROLE_KEY_FILES, rolePathIn } from '@gyblos/config';
import { P2P_ROLES } from '@gyblos/protocol/constants';

import { CLI_E2E } from '../support/cli-e2e-constants';
import { cliE2eHost } from '../support/cli-e2e-host';
import { cliE2eRun } from '../support/cli-e2e-process';
import { refusedInOneLine } from '../support/cli-e2e-refusal';
import { CLI_E2E_OFFERS } from '../support/cli-e2e-setup';
import { NATIVE_CAPABILITY } from '../support/native-runtime';

const NATIVE_CASE = {
  skip: NATIVE_CAPABILITY.transportSkip,
  timeout: CLI_E2E.caseMs,
};

const otherVersion = (saved: string) =>
  saved.replace(/"version":\s*\d+/, '"version":99');

async function paymentRecords(root: string) {
  const names = ['batch-session-v1.json', 'batch-sellers-v1.json'];
  const entries = await readdir(root, { recursive: true, withFileTypes: true });
  return entries
    .filter((entry) => entry.isFile() && names.includes(entry.name))
    .map((entry) => join(entry.parentPath, entry.name));
}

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
        /^gyblos seller: startup failed: PAYMENT_SESSION_UNAVAILABLE \(the payment records of this seller are in use or cannot be read: stop any other seller that uses this home and start again\. If there is none, a record may be damaged: keep every file and ask in the Gyblos Telegram \(https:\/\/t\.me\/gyblos\); never delete them\)$/m,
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

void test(
  'a paid seller whose payment records were damaged is never told that only another seller is in the way',
  NATIVE_CASE,
  async () => {
    const host = await cliE2eHost();
    try {
      const seller = await host.seller();
      const buyer = await host.buyer([seller]);
      await buyer.start();
      assert.equal(
        (await buyer.ask('synthetic question before the damage')).execution,
        'paid',
      );
      assert.equal((await seller.current().stop()).code, 0);
      const records = await paymentRecords(seller.home.root);
      assert.ok(records.length > 0);
      for (const path of records) {
        const saved = await readFile(path, 'utf8');
        for (const damage of [undefined, '{', otherVersion(saved)]) {
          await rm(path);
          if (damage !== undefined)
            await writeFile(path, damage, { mode: FILE_MODES.privateFile });
          const refused = await cliE2eRun(['seller', 'start'], {
            cwd: seller.home.root,
            env: seller.env,
          });
          refusedInOneLine(
            refused,
            seller.home.root,
            /^gyblos seller: startup failed: PAYMENT_SESSION_(?:UNAVAILABLE|UNVERIFIED|BINDING|INVALID) \(.*[Kk]eep every file.*https:\/\/t\.me\/gyblos\); never delete them\)$/m,
          );
          await rm(path, { force: true });
          await writeFile(path, saved, { mode: FILE_MODES.privateFile });
        }
      }
      await seller.start();
    } finally {
      await host.close();
    }
  },
);

void test(
  'a lost payment key stops a seller with a price and never a free one',
  NATIVE_CASE,
  async () => {
    const host = await cliE2eHost();
    try {
      const paid = await host.seller();
      const free = await host.seller(CLI_E2E_OFFERS.FREE);
      for (const seller of [paid, free]) {
        assert.equal((await seller.current().stop()).code, 0);
        for (const name of [
          ROLE_KEY_FILES.authorizer,
          ROLE_KEY_FILES.facilitator,
        ])
          await rm(rolePathIn(seller.env, P2P_ROLES.SELLER, name));
      }
      const refused = await cliE2eRun(['seller', 'start'], {
        cwd: paid.home.root,
        env: paid.env,
      });
      refusedInOneLine(refused, paid.home.root, /ROLE_KEYS_MISSING/);
      await free.start();
      const buyer = await host.buyer([free]);
      await buyer.start();
      assert.equal(
        (await buyer.ask('synthetic question without payment keys')).execution,
        'free',
      );
    } finally {
      await host.close();
    }
  },
);
