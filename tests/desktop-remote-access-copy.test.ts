import assert from 'node:assert/strict';
import { test } from 'node:test';

import { createRemoteAccessHandler } from '@gyblos/desktop/remote-access-handlers';
import {
  REMOTE_ACCESS_ACTION,
  REMOTE_ACCESS_STATE,
  type RemoteAccessStatus,
} from '@gyblos/desktop/remote-access-model';

function harness(status: RemoteAccessStatus) {
  const frame = {};
  const owner = {
    contents: {},
    mainFrame() {
      return frame;
    },
    destroyed() {
      return false;
    },
  };
  const copied: string[] = [];
  const handler = createRemoteAccessHandler(
    owner,
    {
      status: () => Promise.resolve(status),
      enable: () => Promise.resolve(status),
      disable: () => Promise.resolve(status),
    },
    (value) => copied.push(value),
    () => {},
  );
  return {
    copied,
    run: (action: string) =>
      handler.run({ sender: owner.contents, senderFrame: frame }, [{ action }]),
  };
}

void test('the copied public Base URL is the buyer-facing agent endpoint', async () => {
  const online: RemoteAccessStatus = {
    state: REMOTE_ACCESS_STATE.ONLINE,
    url: 'https://portal.example.com',
    inFlight: null,
    ready: true,
    draining: false,
    configured: true,
  };
  const { copied, run } = harness(online);
  await run(REMOTE_ACCESS_ACTION.COPY_URL);
  assert.deepEqual(copied, ['https://portal.example.com/v1']);
});
