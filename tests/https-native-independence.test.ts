import assert from 'node:assert/strict';
import { registerHooks } from 'node:module';
import { after, test } from 'node:test';

const attempts: string[] = [];
const hooks = registerHooks({
  resolve(name, context, next) {
    if (name === '@number0/iroh') {
      attempts.push(name);
      throw new Error('Iroh is not installed');
    }
    return next(name, context);
  },
});
after(() => hooks.deregister());

void test('an HTTPS seller can load the node without the optional Iroh binding', async () => {
  const { createNode } = await import('@gyblos/node');
  assert.equal(typeof createNode, 'function');
  assert.deepEqual(attempts, []);
});

void test('the public buyer and managed buyer can load channels without Iroh', async () => {
  await import('@gyblos/buyer/free-startup');
  await import('@gyblos/buyer/session-manager');
  await import('@gyblos/gateway/merchant-main');
  assert.deepEqual(attempts, []);
});
