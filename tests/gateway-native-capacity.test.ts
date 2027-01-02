import assert from 'node:assert/strict';
import test from 'node:test';

import { startFreeBuyer } from '@gyblos/buyer/free-startup';
import { BUYER_AUTH_KEYS } from '@gyblos/config/buyer-auth';
import { SOLANA_NETWORKS } from '@gyblos/config/network';
import { buyerIdentity, execution } from '@gyblos/gateway/host';
import { signInAcceptanceBuyer } from '@gyblos/lab-harness/acceptance/buyer-session';
import { UnsentSellerBusyError } from '@gyblos/node/buyer-paid-error';
import {
  CONTROL_CODES,
  FREE_EXECUTION_CODES,
} from '@gyblos/protocol/constants';
import type { ControlResponse } from '@gyblos/protocol/control-types';
import { FreeClientError } from '@gyblos/transport-iroh/free-client';

import { asMap } from './support/gateway';
import { pinnedSeller } from './support/gateway-login';
import { openGateway } from './support/gateway-open';
import { temporaryBuyer } from './support/gateway-seller';
import { endpoint, within } from './support/native-fixture';
import { NATIVE_CAPABILITY } from './support/native-runtime';

for (const [scenario, status] of [
  ['seller occupied at selection', 429],
  ['remote refusal with safe failover', 429],
  ['remote refusal with failover disabled', 429],
  ['remote refusal before send', 429],
  ['local refusal', 503],
  ['consumer failure', 503],
  ['prior delivery', 503],
  ['seller unreachable', 503],
  ['other seller', 503],
] as const)
  void test(
    'free gateway reports only confirmed pinned capacity for ' + scenario,
    { skip: NATIVE_CAPABILITY.transportSkip },
    async (t) => {
      const close = await temporaryBuyer(t);
      await buyerIdentity('42', SOLANA_NETWORKS.MAINNET);
      const original = Object.getOwnPropertyDescriptor(BUYER_AUTH_KEYS, 0);
      assert.ok(original);
      t.after(() => {
        Object.defineProperty(BUYER_AUTH_KEYS, 0, original);
      });
      await signInAcceptanceBuyer();
      const never = scenario === 'remote refusal with failover disabled';
      const { target, service, list, fixture } = await pinnedSeller(t, never);
      const selection = scenario === 'seller occupied at selection';
      const respond = service.respond.bind(service);
      if (selection)
        t.mock.method(
          service,
          'respond',
          async (
            ...args: Parameters<typeof respond>
          ): Promise<ControlResponse> => {
            const { version, requestId } = await respond(...args);
            return { version, requestId, error: { code: CONTROL_CODES.BUSY } };
          },
        );
      let attempts = 0;
      let resendsEnabled: boolean | undefined;
      const policy = execution([target], list);
      const host = await startFreeBuyer({
        port: 0,
        bind: async (bytes) => endpoint(bytes),
        execution: async (ctx) =>
          policy({
            ...ctx,
            dependencies: {
              ...ctx.dependencies,
              execute: async (winner) => {
                attempts++;
                resendsEnabled = ctx.dependencies.resendAfterSend;
                if (
                  scenario !== 'seller unreachable' &&
                  scenario !== 'other seller'
                )
                  throw new FreeClientError(
                    FREE_EXECUTION_CODES.BUSY,
                    scenario !== 'remote refusal before send',
                    scenario !== 'local refusal',
                    scenario === 'prior delivery'
                      ? { delivered: { outputTokens: 1 } }
                      : {},
                    false,
                    scenario === 'consumer failure',
                  );
                throw new UnsentSellerBusyError(
                  scenario === 'other seller' ? 'different' : winner.nodeId,
                  true,
                  scenario === 'seller unreachable',
                );
              },
            },
          }),
      });
      close(host);
      let calls = 0;
      const f = await openGateway(t, async (_slot, command, body, signal) => {
        calls++;
        assert.equal(command, 'chat');
        return host.chat.request(host.url, {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify(body),
          signal,
        });
      });
      f.env.SHARED_BUYERS = JSON.stringify([
        { ...f.slot, models: [target.id] },
      ]);
      const user = await f.join(911);
      const response = await within(
        user.chat({
          model: target.id,
          messages: [{ role: 'user', content: 'hello' }],
          max_tokens: 10,
        }),
      );
      assert.equal(attempts, selection ? 0 : 1);
      if (!selection) assert.equal(resendsEnabled, !never);
      assert.equal(fixture.calls(), 0);
      assert.equal(calls, 1);
      assert.equal(response.status, status);
      assert.equal(response.headers.get('x-should-retry'), 'false');
      assert.ok(response.headers.has('x-request-id'));
      const code = status === 429 ? 'limit_reached' : 'buyer_unavailable';
      assert.deepEqual((await asMap(response)).error, {
        type: 'gateway_error',
        code,
        message: code,
      });
    },
  );
