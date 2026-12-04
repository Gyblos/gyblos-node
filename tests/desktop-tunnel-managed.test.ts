import assert from 'node:assert/strict';
import test from 'node:test';

import { TUNNEL_CODES } from '@gyblos/buyer/gateway-tunnel-constants';
import { GATEWAY_STATES } from '@gyblos/desktop/gateway-managed';
import { createRemoteAccessHandler } from '@gyblos/desktop/remote-access-handlers';
import {
  tunnelWorkerArguments,
  tunnelWorkerEnvironment,
} from '@gyblos/desktop/remote-access-launch';
import {
  REMOTE_ACCESS_ACTION,
  REMOTE_ACCESS_STATE,
} from '@gyblos/desktop/remote-access-model';
import {
  ManagedTunnel,
  type TunnelStartInput,
} from '@gyblos/desktop/tunnel-managed';

class ManagedDouble {
  starts: TunnelStartInput[] = [];
  stops = 0;
  state: string = GATEWAY_STATES.STOPPED;
  failWith: Error | undefined;
  async start(_home: string, input?: TunnelStartInput) {
    if (!input) throw new Error('missing input');
    this.starts.push(input);
    if (this.failWith) throw this.failWith;
    this.state = GATEWAY_STATES.RUNNING;
    return { url: 'http://127.0.0.1:4040', port: 4040 };
  }
  async stop() {
    this.stops++;
    this.state = GATEWAY_STATES.STOPPED;
  }
  async close() {
    await this.stop();
  }
  status() {
    return { state: this.state };
  }
}
function storeDouble(saved?: string) {
  const writes: string[] = [];
  return {
    writes,
    async read() {
      return saved;
    },
    async write(url: string) {
      writes.push(url);
    },
  };
}
void test('status never starts the tunnel and enable reaches online with validated setup', async () => {
  const managed = new ManagedDouble();
  const store = storeDouble();
  const tunnel = new ManagedTunnel(managed, store, '/synthetic-home');
  assert.equal(tunnel.status().state, REMOTE_ACCESS_STATE.OFF);
  assert.equal(managed.starts.length, 0);
  const starting = tunnel.enable({
    publicUrl: 'https://gateway.example.com',
  });
  assert.equal(tunnel.status().state, REMOTE_ACCESS_STATE.STARTING);
  const status = await starting;
  assert.equal(status.state, REMOTE_ACCESS_STATE.ONLINE);
  assert.equal(status.url, 'https://gateway.example.com');
  assert.equal(status.ready, true);
  assert.deepEqual(managed.starts, [
    { publicUrl: 'https://gateway.example.com' },
  ]);
  assert.deepEqual(store.writes, ['https://gateway.example.com']);
});
void test('a saved public URL enables sharing and a token is passed only as lifecycle input', async () => {
  const managed = new ManagedDouble();
  const store = storeDouble('https://saved.example.com');
  const tunnel = new ManagedTunnel(managed, store, '/synthetic-home');
  const status = await tunnel.enable({ token: 'synthetic-token-canary' });
  assert.equal(status.state, REMOTE_ACCESS_STATE.ONLINE);
  assert.equal(status.url, 'https://saved.example.com');
  assert.deepEqual(managed.starts, [
    { publicUrl: 'https://saved.example.com', token: 'synthetic-token-canary' },
  ]);
  assert.equal(
    JSON.stringify(status).includes('synthetic-token-canary'),
    false,
  );
  assert.deepEqual(store.writes, []);
});
void test('connector acquisition failure maps to binary-missing and retry is manual', async () => {
  const managed = new ManagedDouble();
  const failure = new Error('start failed');
  Object.defineProperty(failure, 'code', { value: TUNNEL_CODES.ACQUIRE });
  managed.failWith = failure;
  const tunnel = new ManagedTunnel(managed, storeDouble(), '/synthetic-home');
  const failed = await tunnel.enable({
    publicUrl: 'https://gateway.example.com',
  });
  assert.equal(failed.state, REMOTE_ACCESS_STATE.BINARY_MISSING);
  assert.equal(managed.starts.length, 1);
  managed.failWith = undefined;
  const retry = await tunnel.enable({
    publicUrl: 'https://gateway.example.com',
  });
  assert.equal(retry.state, REMOTE_ACCESS_STATE.ONLINE);
  assert.equal(managed.starts.length, 2);
});
void test('disable waits for the supervised stop and exposes draining only during teardown', async () => {
  const managed = new ManagedDouble();
  const tunnel = new ManagedTunnel(managed, storeDouble(), '/synthetic-home');
  await tunnel.enable({ publicUrl: 'https://gateway.example.com' });
  let release = () => {};
  managed.stop = async () => {
    await new Promise<void>((resolve) => {
      release = resolve;
    });
    managed.state = GATEWAY_STATES.STOPPED;
  };
  const stopping = tunnel.disable();
  assert.equal(tunnel.status().draining, true);
  assert.equal(tunnel.status().state, REMOTE_ACCESS_STATE.ONLINE);
  release();
  const stopped = await stopping;
  assert.equal(stopped.state, REMOTE_ACCESS_STATE.OFF);
  assert.equal(stopped.url, null);
  assert.equal(stopped.draining, false);
});

void test('the worker launch keeps the connector token out of argv and inside the private environment', () => {
  const input = {
    publicUrl: 'https://gateway.example.com',
    token: 'synthetic-token-canary',
  };
  const args = tunnelWorkerArguments(input);
  const environment = tunnelWorkerEnvironment('/synthetic-home', input, {
    PATH: '/synthetic-bin',
    HOME: '/synthetic-user',
    GYBLOS_CLOUDFLARE_TUNNEL_TOKEN: 'outer-token-canary',
    SystemRoot: 'C:\\Windows',
  });
  assert.equal(args.includes('synthetic-token-canary'), false);
  assert.equal(JSON.stringify(args).includes('synthetic-token-canary'), false);
  assert.equal(
    environment.GYBLOS_CLOUDFLARE_TUNNEL_TOKEN,
    'synthetic-token-canary',
  );
  assert.equal(environment.GYBLOS_HOME, '/synthetic-home');
  assert.equal(environment.SystemRoot, 'C:\\Windows');
  assert.equal(
    Object.values(environment).includes('outer-token-canary'),
    false,
  );
});
void test('the IPC handler checks the sender, accepts exactly one request and copies only the online URL', async () => {
  const tunnel = new ManagedTunnel(
    new ManagedDouble(),
    storeDouble(),
    '/synthetic-home',
  );
  const copied: string[] = [];
  const owner = {
    contents: {},
    mainFrame() {
      return this.contents;
    },
    destroyed() {
      return false;
    },
  };
  const handler = createRemoteAccessHandler(owner, tunnel, (value) => {
    copied.push(value);
  });
  const event = { sender: owner.contents, senderFrame: owner.contents };
  await assert.rejects(
    handler.run({ sender: {}, senderFrame: owner.contents }, [
      { action: REMOTE_ACCESS_ACTION.STATUS },
    ]),
  );
  await assert.rejects(handler.run(event, []));
  await assert.rejects(
    handler.run(event, [
      { action: REMOTE_ACCESS_ACTION.STATUS },
      { action: REMOTE_ACCESS_ACTION.STATUS },
    ]),
  );
  assert.equal(
    (await handler.run(event, [{ action: REMOTE_ACCESS_ACTION.COPY_URL }]))
      .state,
    REMOTE_ACCESS_STATE.OFF,
  );
  assert.deepEqual(copied, []);
  await handler.run(event, [
    {
      action: REMOTE_ACCESS_ACTION.ENABLE,
      publicUrl: 'https://gateway.example.com',
    },
  ]);
  await handler.run(event, [{ action: REMOTE_ACCESS_ACTION.COPY_URL }]);
  assert.deepEqual(copied, ['https://gateway.example.com']);
});
