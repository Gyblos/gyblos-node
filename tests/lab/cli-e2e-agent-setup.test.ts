import assert from 'node:assert/strict';
import { stat } from 'node:fs/promises';
import { test } from 'node:test';

import { AGENT_TOOLS, agentFilePath } from '@gyblos/node/agent-setup';

import { CLI_E2E } from '../support/cli-e2e-constants';
import { cliE2eHost } from '../support/cli-e2e-host';
import { NATIVE_CAPABILITY } from '../support/native-runtime';

void test(
  'buyer agent --write leaves an unchanged tool file as it is, with the same inode, on every rerun',
  { skip: NATIVE_CAPABILITY.transportSkip, timeout: CLI_E2E.caseMs },
  async () => {
    const host = await cliE2eHost();
    try {
      const seller = await host.seller();
      const buyer = await host.buyer([seller]);
      const command = ['buyer', 'agent', AGENT_TOOLS.PI, '--write'];
      const first = await buyer.run(command);
      assert.equal(first.code, 0, first.stderr);
      const file = agentFilePath(AGENT_TOOLS.PI, buyer.home.root, {});
      const before = await stat(file);
      const second = await buyer.run(command);
      assert.equal(second.code, 0, second.stderr);
      assert.equal((await stat(file)).ino, before.ino);
    } finally {
      await host.close();
    }
  },
);
