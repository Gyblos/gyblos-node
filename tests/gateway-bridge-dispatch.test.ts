import assert from 'node:assert/strict';
import { test } from 'node:test';

import { bridgePort } from '@gyblos/gateway/broker';
import type { GatewayPorts } from '@gyblos/gateway/edge';

import { managedGateway, paidReply } from './support/gateway-managed';

for (const mode of [
  'lookup',
  'upgrade',
  'aborted',
  'accept',
  'send',
] as const) {
  void test(
    'managed reservation follows the dispatch boundary on ' + mode,
    async (t) => {
      const controller = new AbortController();
      const sent: string[] = [];
      let port: GatewayPorts['bridge'];
      let first = true;
      const f = await managedGateway(t, async (account, command, data) => {
        if (!first) return Response.json(paidReply());
        first = false;
        return port(account, command, data, controller.signal);
      });
      const key = await f.spend();
      await f.fund();
      port = bridgePort(
        {
          getByName: () => {
            if (mode === 'lookup') throw Error('lookup');
            return {
              fetch: async () => {
                if (mode === 'upgrade') throw Error('upgrade');
                if (mode === 'aborted') controller.abort();
                const peer = Object.assign(new EventTarget(), {
                  accept: () => {
                    if (mode === 'accept') throw Error('accept');
                  },
                  close: () => {},
                  send: (data: string) => {
                    sent.push(data);
                    throw Error('delivery unknown');
                  },
                });
                return Object.defineProperty(new Response(null), 'webSocket', {
                  value: peer,
                });
              },
            };
          },
        },
        f.env,
      );
      const result = await f.post(key);
      const balance = await f.balance();
      if (mode === 'send') {
        assert.equal(result.status, 502);
        assert.ok(sent.some((line) => line.includes('"type":"request"')));
        assert.equal(balance.heldMicros, 502000);
        assert.notEqual((await f.post(key)).status, 200);
        assert.equal(f.calls.length, 1);
      } else {
        assert.ok(!sent.some((line) => line.includes('"type":"request"')));
        assert.equal(balance.heldMicros, 0);
        assert.equal(balance.availableMicros, 5000000);
        assert.equal(result.status, 503);
        assert.equal((await f.post(key)).status, 200);
        assert.equal(f.calls.length, 2);
      }
      const id = 'managed-' + f.seller.seller;
      f.configure([{ ...f.seller, transport: 'https', capacity: 2 }]);
      const receipt = await port(
        { id, login: id, secret: f.seller.secret },
        'receipt',
        {},
        controller.signal,
      );
      assert.doesNotMatch(await receipt.text(), /gyblos_never_sent/);
    },
  );
}
