import assert from 'node:assert/strict';
import { test } from 'node:test';

import { CLI_E2E } from '../support/cli-e2e-constants';
import {
  CLI_E2E_OFFERS,
  CLI_E2E_PRICES,
  cliE2eHost,
} from '../support/cli-e2e-host';
import { cliE2eListed } from '../support/cli-e2e-listed';
import { NATIVE_CAPABILITY } from '../support/native-runtime';

const COMMANDS: readonly [args: string, exit: number, ok: boolean][] = [
  ['init', 1, false],
  ['balance', 0, true],
  ['whoami', 0, true],
  ['sellers', 0, true],
  ['channels', 0, true],
  ['channels close ab', 1, false],
  ['withdraw --yes', 0, true],
  ['max 0.1', 0, true],
  ['auto off', 1, false],
  ['when-exhausted ask', 0, true],
  ['max-channels 2', 0, true],
  ['code off', 0, true],
  ['agent codex', 0, true],
  ['doctor', 0, true],
];

void test(
  'the buyer commands with --json in a set up home write one document with the exit code of the text run',
  { skip: NATIVE_CAPABILITY.transportSkip, timeout: CLI_E2E.caseMs },
  async () => {
    const host = await cliE2eHost();
    try {
      const seller = await host.seller(CLI_E2E_OFFERS.PAID, CLI_E2E_PRICES.LOW);
      await cliE2eListed(host, seller);
      const buyer = await host.buyer([seller]);
      const seen: unknown[] = [];
      for (const [args] of COMMANDS) {
        const command = ['buyer', ...args.split(' ')];
        const text = await buyer.run(command);
        const json = await buyer.run([...command, '--json']);
        const document = JSON.parse(json.stdout) as Record<string, unknown>;
        seen.push([args, text.code, json.code, document.ok, json.stderr]);
      }
      assert.deepEqual(
        seen,
        COMMANDS.map(([args, exit, ok]) => [args, exit, exit, ok, '']),
      );
      assert.equal(host.externalBlocked(), false);
    } finally {
      await host.close();
    }
  },
);
