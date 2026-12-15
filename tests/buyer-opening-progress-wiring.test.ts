import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { registerHooks } from 'node:module';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, test } from 'node:test';

import type { OpeningProgress } from '@gyblos/node/batch-buyer';
import { OPENING_PROGRESS_PHASES } from '@gyblos/node/constants';

const captured: unknown[] = [];
Reflect.set(globalThis, 'capturedPoolOptions', captured);
const originalHome = process.env.GYBLOS_HOME;
const homeDirectory = mkdtempSync(join(tmpdir(), 'gyblos-opening-wiring-'));
process.env.GYBLOS_HOME = join(homeDirectory, 'home');
let hooks: { deregister(): void } | undefined;
after(() => {
  hooks?.deregister();
  Reflect.deleteProperty(globalThis, 'capturedPoolOptions');
  if (originalHome === undefined) delete process.env.GYBLOS_HOME;
  else process.env.GYBLOS_HOME = originalHome;
  rmSync(homeDirectory, { recursive: true, force: true });
});

const realPool = import.meta.resolve('@gyblos/node/buyer-session-pool');
const manager = import.meta.resolve('@gyblos/buyer/session-manager');
const capturing = `import * as real from ${JSON.stringify(realPool)};
export * from ${JSON.stringify(realPool)};
export function createBuyerSessionPool(options) {
  globalThis.capturedPoolOptions.push(options);
  return real.createBuyerSessionPool(options);
}`;
hooks = registerHooks({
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

void test('the buyer manager passes its opening progress sink to the pool, so a wait reports through it', async () => {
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
  const events: OpeningProgress[] = [];
  const options: Parameters<typeof makeManager>[1] = {
    onOpeningProgress: (progress) => events.push(progress),
  };
  makeManager(context, options, policy, state);
  const [poolOptions] = captured;
  if (typeof poolOptions !== 'object' || poolOptions === null)
    assert.fail('the pool was not created with options');
  const onOpeningProgress: unknown = Reflect.get(
    poolOptions,
    'onOpeningProgress',
  );
  if (typeof onOpeningProgress !== 'function')
    assert.fail('the pool options carry no onOpeningProgress');
  onOpeningProgress({
    phase: OPENING_PROGRESS_PHASES.OPENING,
    elapsedMs: 5000,
  });
  assert.deepEqual(events, [
    { phase: OPENING_PROGRESS_PHASES.OPENING, elapsedMs: 5000 },
  ]);
});
