import assert from 'node:assert/strict';
import { once } from 'node:events';
import { createServer } from 'node:net';
import { test } from 'node:test';

import { validatorChannel } from './channel-validator';
import { validatorChannel as offerChannel } from './offer-validator-local';

for (const port of [18858, 18859, 18860, 28858, 28859, 28860]) {
  const alternate = port >= 28858;
  void test(
    'a conflicting local validator stops setup before any RPC on ' + port,
    async (t) => {
      let connections = 0;
      await using occupied = createServer((socket) => {
        connections++;
        socket.destroy();
      });
      occupied.listen(port, '127.0.0.1');
      await once(occupied, 'listening');
      await assert.rejects(
        validatorChannel(t, '12'.repeat(32), '34'.repeat(32), true, 2, {
          alternate,
          get cold(): boolean {
            throw new Error('Unexpected validator setup');
          },
        }),
        { code: 'EADDRINUSE' },
      );
      if (!alternate)
        await assert.rejects(
          offerChannel(t, '12'.repeat(32), '34'.repeat(32)),
          {
            code: 'EADDRINUSE',
          },
        );
      assert.equal(occupied.listening, true);
      assert.equal(connections, 0);
    },
  );
}
