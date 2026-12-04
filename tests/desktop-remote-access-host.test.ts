import assert from 'node:assert/strict';
import test from 'node:test';

import {
  createRemoteAccessHandlers,
  missingRemoteSupervision,
  type SharingSupervision,
} from '@gyblos/desktop/remote-access-handlers';
import {
  REMOTE_ACCESS_STATE,
  type RemoteAccessStateName,
} from '@gyblos/desktop/remote-access-model';

function fakeSupervision(initial: RemoteAccessStateName = 'off') {
  const calls: string[] = [];
  const internal = {
    state: initial,
    url: null as string | null,
    inFlight: null as number | null,
    ready: false,
    draining: false,
  };
  const supervision: SharingSupervision & {
    set(patch: Partial<typeof internal>): void;
    calls: string[];
  } = {
    calls,
    set(patch) {
      Object.assign(internal, patch);
    },
    enable() {
      calls.push('enable');
    },
    disable() {
      calls.push('disable');
    },
    retry() {
      calls.push('retry');
    },
    close() {},
    status() {
      return { ...internal };
    },
  };
  return supervision;
}
function harness(supervision: SharingSupervision) {
  const copies: string[] = [];
  const ownerContents = {};
  const frame = {};
  const owner = {
    contents: ownerContents,
    mainFrame: () => frame,
    destroyed: () => false,
  };
  const host = createRemoteAccessHandlers({
    supervision,
    owner,
    copy: (value: string) => copies.push(value),
  });
  const event = { sender: ownerContents, senderFrame: frame };
  return { host, event, copies };
}
void test('the missing supervision is binary-missing terminal with inert actions', async () => {
  const supervision = missingRemoteSupervision();
  const { host, event } = harness(supervision);
  for (const action of ['status', 'enable', 'disable', 'retry', 'copy-url']) {
    const next = await host.run(event, [{ action }]);
    assert.equal(next.state, REMOTE_ACCESS_STATE.BINARY_MISSING);
    assert.equal(next.url, null);
  }
});
void test('actions reach the supervision exactly once each', async () => {
  const supervision = fakeSupervision();
  const { host, event } = harness(supervision);
  await host.run(event, [{ action: 'enable' }]);
  supervision.set({
    state: 'online',
    url: 'https://synthetic-name.trycloudflare.com/v1',
    ready: true,
  });
  await host.run(event, [{ action: 'disable' }]);
  supervision.set({ state: 'error', url: null, ready: false });
  await host.run(event, [{ action: 'retry' }]);
  assert.deepEqual(supervision.calls, ['enable', 'disable', 'retry']);
});
void test('enable is rejected unless the state machine is off', async () => {
  for (const state of ['starting', 'online', 'error']) {
    const supervision = fakeSupervision(state as RemoteAccessStateName);
    if (state === 'online')
      supervision.set({
        url: 'https://synthetic-name.trycloudflare.com/v1',
        ready: true,
      });
    const { host, event } = harness(supervision);
    await host.run(event, [{ action: 'enable' }]);
    assert.deepEqual(supervision.calls, [], 'enable from ' + state);
  }
});
void test('retry is rejected unless the state machine errored', async () => {
  for (const state of ['off', 'starting', 'online']) {
    const supervision = fakeSupervision(state as RemoteAccessStateName);
    if (state === 'online')
      supervision.set({
        url: 'https://synthetic-name.trycloudflare.com/v1',
        ready: true,
      });
    const { host, event } = harness(supervision);
    await host.run(event, [{ action: 'retry' }]);
    assert.deepEqual(supervision.calls, [], 'retry from ' + state);
  }
});
void test('disable reaches the supervision except from the off state', async () => {
  const offSupervision = fakeSupervision();
  const offHarness = harness(offSupervision);
  await offHarness.host.run(offHarness.event, [{ action: 'disable' }]);
  assert.deepEqual(offSupervision.calls, [], 'disable from off');
  const supervision = fakeSupervision(REMOTE_ACCESS_STATE.ERROR);
  const { host, event } = harness(supervision);
  await host.run(event, [{ action: 'disable' }]);
  assert.deepEqual(supervision.calls, ['disable'], 'disable from error');
});
void test('status polling never enables sharing', async () => {
  const supervision = fakeSupervision();
  const { host, event } = harness(supervision);
  await host.run(event, [{ action: 'status' }]);
  await host.run(event, [{ action: 'status' }]);
  assert.deepEqual(supervision.calls, []);
});
void test('a binary-missing supervision never receives lifecycle actions', async () => {
  const supervision = fakeSupervision(REMOTE_ACCESS_STATE.BINARY_MISSING);
  const { host, event } = harness(supervision);
  await host.run(event, [{ action: 'enable' }]);
  await host.run(event, [{ action: 'retry' }]);
  await host.run(event, [{ action: 'disable' }]);
  assert.deepEqual(supervision.calls, []);
});
void test('wire statuses are validated and reshaped before reaching the renderer', async () => {
  const supervision = fakeSupervision(REMOTE_ACCESS_STATE.ONLINE);
  supervision.set({
    url: 'https://synthetic-name.trycloudflare.com/v1',
    ready: true,
    inFlight: 2,
  });
  const { host, event } = harness(supervision);
  const next = await host.run(event, [{ action: 'status' }]);
  assert.equal(next.state, REMOTE_ACCESS_STATE.ONLINE);
  assert.equal(next.url, 'https://synthetic-name.trycloudflare.com/v1');
  assert.equal(next.inFlight, 2);
});
void test('an out-of-contract supervision status never reaches the renderer', async () => {
  const supervision = fakeSupervision(REMOTE_ACCESS_STATE.ONLINE);
  supervision.set({ url: 'http://127.0.0.1:4034/v1', ready: true });
  const { host, event } = harness(supervision);
  await assert.rejects(() => host.run(event, [{ action: 'status' }]));
});
void test('copy-url copies through the host clipboard only while online', async () => {
  const supervision = fakeSupervision(REMOTE_ACCESS_STATE.ONLINE);
  supervision.set({
    url: 'https://synthetic-name.trycloudflare.com/v1',
    ready: true,
  });
  const { host, event, copies } = harness(supervision);
  await host.run(event, [{ action: 'copy-url' }]);
  assert.deepEqual(copies, ['https://synthetic-name.trycloudflare.com/v1']);
  supervision.set({ state: 'off', url: null, ready: false });
  await host.run(event, [{ action: 'copy-url' }]);
  assert.equal(copies.length, 1);
});
void test('foreign senders, frames and malformed inputs are rejected', async () => {
  const supervision = fakeSupervision();
  const { host, event } = harness(supervision);
  await assert.rejects(() =>
    host.run({ sender: {}, senderFrame: event.senderFrame }, [
      { action: 'status' },
    ]),
  );
  await assert.rejects(() =>
    host.run({ sender: event.sender, senderFrame: {} }, [{ action: 'status' }]),
  );
  await assert.rejects(() => host.run(event, []));
  await assert.rejects(() =>
    host.run(event, [{ action: 'status' }, { action: 'status' }]),
  );
  await assert.rejects(() => host.run(event, ['status']));
  await assert.rejects(() => host.run(event, [{ action: 'nonsense' }]));
  await assert.rejects(() =>
    host.run(event, [{ action: 'status', extra: true }]),
  );
});

void test('close waits for asynchronous supervision teardown', async () => {
  const supervision = fakeSupervision();
  let release = () => {};
  const gate = new Promise<void>((resolve) => {
    release = resolve;
  });
  const order: string[] = [];
  supervision.close = () => {
    order.push('close-called');
    return gate.then(() => {
      order.push('close-resolved');
    });
  };
  const { host } = harness(supervision);
  const closing = Promise.resolve(host.close()).then(() => {
    order.push('host-closed');
  });
  await new Promise((resolve) => setImmediate(resolve));
  assert.deepEqual(order, ['close-called'], 'host close must not settle early');
  release();
  await closing;
  assert.deepEqual(order, ['close-called', 'close-resolved', 'host-closed']);
});
