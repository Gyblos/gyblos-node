import assert from 'node:assert/strict';
import { setImmediate } from 'node:timers/promises';

import { parseJson, record } from '@gyblos/gateway/contract';
import worker from '@gyblos/gateway/worker';

import type { managedGateway } from './gateway-managed';

export type Gateway = Awaited<ReturnType<typeof managedGateway>>;
export const sweep = '*/2 * * * *';
export type Reply = { status: number; data: unknown };
export function connect(
  f: Pick<Gateway, 'env'>,
  reply: (lineId: string, seller: string) => Reply | null,
) {
  const calls: { account: string; command: unknown; body: unknown }[] = [];
  let active = 0;
  let peak = 0;
  const getByName = (account: string) => ({
    fetch: async () => {
      const socket = new EventTarget();
      const message = (body: unknown) =>
        socket.dispatchEvent(
          new MessageEvent('message', { data: JSON.stringify(body) }),
        );
      const send = (raw: string) => {
        const item = parseJson(raw);
        assert.ok(record(item) && record(item.body));
        const { requestId, seller } = item.body;
        assert.ok(typeof requestId === 'string' && typeof seller === 'string');
        calls.push({ account, command: item.command, body: item.body });
        const response = reply(requestId, seller);
        if (response === null) throw Error('offline');
        active++;
        peak = Math.max(peak, active);
        void setImmediate().then(() => {
          active--;
          message({
            type: 'head',
            id: item.id,
            status: response.status,
            sse: false,
          });
          message({
            type: 'chunk',
            id: item.id,
            data: JSON.stringify(response.data),
          });
          message({ type: 'end', id: item.id });
        });
      };
      Object.assign(socket, { send, close: () => {}, accept: () => {} });
      return Object.defineProperty(new Response(null), 'webSocket', {
        value: socket,
      });
    },
  });
  const run = (cron = sweep) =>
    worker.scheduled(
      { cron },
      {
        ...f.env,
        HOSTS: { getByName },
        ASSETS: { fetch: async () => assert.fail('asset') },
        LOGIN_LIMITER: { limit: async () => assert.fail('rate limit') },
      },
    );
  return { calls, run, peak: () => peak };
}
