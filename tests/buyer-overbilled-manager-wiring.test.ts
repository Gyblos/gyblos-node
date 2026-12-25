import assert from 'node:assert/strict';
import { registerHooks } from 'node:module';
import test from 'node:test';

import { OVERBILLED_KINDS } from '@gyblos/node/constants';

const captured: unknown[] = [];
Reflect.set(globalThis, 'capturedPoolOptions', captured);

const realPool = import.meta.resolve('@gyblos/node/buyer-session-pool');
const manager = import.meta.resolve('@gyblos/buyer/session-manager');
const capturing = `import * as real from ${JSON.stringify(realPool)};
export * from ${JSON.stringify(realPool)};
export function createBuyerSessionPool(options) {
  globalThis.capturedPoolOptions.push(options);
  return real.createBuyerSessionPool(options);
}`;
registerHooks({
  resolve(name, context, next) {
    return name === '@gyblos/node/buyer-session-pool' &&
      context.parentURL === manager
      ? {
          url: 'data:text/javascript,' + encodeURIComponent(capturing),
          shortCircuit: true,
        }
      : next(name, context);
  },
});

void test('the buyer manager passes its overbilled report to the pool, which marks the seller stopped', async () => {
  const { makeManager } = await import('@gyblos/buyer/session-manager');
  const state: Parameters<typeof makeManager>[3] = {
    selections: new Map(),
    sending: new Map(),
  };
  const context = {
    prepared: {
      config: {
        discovery: undefined,
        sellers: [],
        request: { maxAtomic: '1000' },
      },
    },
    role: { rpcUrl: 'http://127.0.0.1:1' },
    endpoint: {},
    relayOnly: false,
    dependencies: {},
  } as unknown as Parameters<typeof makeManager>[0];
  const policy = {
    depositAtomic: '10000',
    lifetimeMs: 3600000,
    withdrawDelaySeconds: 900,
  } as unknown as Parameters<typeof makeManager>[2];
  makeManager(context, {} as Parameters<typeof makeManager>[1], policy, state);
  const [options] = captured;
  if (typeof options !== 'object' || options === null)
    assert.fail('the pool was not created with options');
  const onOverbilled = Reflect.get(options, 'onOverbilled');
  if (typeof onOverbilled !== 'function')
    assert.fail('the pool options carry no onOverbilled');
  onOverbilled('A', OVERBILLED_KINDS.IMPOSSIBLE);
  const { stoppedSellers } = await import('@gyblos/buyer/session-retirement');
  assert.deepEqual(stoppedSellers(state), ['A']);
});
