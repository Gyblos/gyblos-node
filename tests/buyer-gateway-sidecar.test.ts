import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';

import { runGatewaySidecar } from '@gyblos/buyer/gateway-sidecar';
import { GATEWAY_SIDECAR } from '@gyblos/protocol/buyer-api';

class Port extends EventEmitter {
  posted: unknown[] = [];
  postMessage(message: unknown) {
    this.posted.push(message);
  }
}
async function home() {
  const root = await mkdtemp(join(tmpdir(), 'gyblos-gateway-sidecar-test-'));
  return root;
}
void test('a missing upstream surfaces the startup code over the parent port', async () => {
  const root = await home();
  try {
    const port = new Port();
    let code = -1;
    await runGatewaySidecar(port as never, { GYBLOS_HOME: root }, (value) => {
      code = value;
    });
    assert.equal(code, 1);
    const error = port.posted.find(
      (message) =>
        message &&
        typeof message === 'object' &&
        (message as Record<string, unknown>).kind === GATEWAY_SIDECAR.ERROR,
    ) as Record<string, unknown> | undefined;
    assert.ok(error);
    assert.match(String(error.code), /^GATEWAY_/);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});
void test('unrelated parent messages never stop the sidecar', async () => {
  const root = await home();
  try {
    const port = new Port();
    let exited = false;
    const running = runGatewaySidecar(
      port as never,
      { GYBLOS_HOME: root },
      () => {
        exited = true;
      },
    );
    port.emit('message', { data: { kind: 'unrelated' } });
    port.emit('message', { data: GATEWAY_SIDECAR.STOP });
    await running;
    assert.equal(exited, true);
    assert.ok(
      !port.posted.some(
        (message) =>
          message &&
          typeof message === 'object' &&
          (message as Record<string, unknown>).kind === GATEWAY_SIDECAR.READY,
      ),
    );
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});
