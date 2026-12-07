import assert from 'node:assert/strict';
import test from 'node:test';

import { TUNNEL_CODES } from '@gyblos/buyer/portal-tunnel-constants';
import { PORTAL_STATES } from '@gyblos/desktop/portal-managed';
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
  state: string = PORTAL_STATES.STOPPED;
  failWith: Error | undefined;
  async start(_home: string, input?: TunnelStartInput) {
    if (!input) throw new Error('missing input');
    this.starts.push(input);
    if (this.failWith) throw this.failWith;
    this.state = PORTAL_STATES.RUNNING;
    return { url: 'http://127.0.0.1:4040', port: 4040 };
  }
  async stop() {
    this.stops++;
    this.state = PORTAL_STATES.STOPPED;
  }
  async close() {
    await this.stop();
  }
  status() {
    return { state: this.state };
  }
}
const TOKEN = 'synthetic-token-canary';
function setup(publicUrl: string, token = TOKEN) {
  return { publicUrl, token };
}
function storeDouble(saved?: string, token = TOKEN) {
  const writes: Array<ReturnType<typeof setup>> = [];
  let current = saved ? setup(saved, token) : undefined;
  return {
    writes,
    async read() {
      return current;
    },
    async write(next: ReturnType<typeof setup>) {
      writes.push(next);
      current = next;
    },
  };
}
void test('status never starts the tunnel and enable reaches online with validated setup', async () => {
  const managed = new ManagedDouble();
  const store = storeDouble();
  const tunnel = new ManagedTunnel(managed, store, '/synthetic-home');
  assert.equal((await tunnel.status()).state, REMOTE_ACCESS_STATE.OFF);
  assert.equal(managed.starts.length, 0);
  const starting = tunnel.enable({
    publicUrl: 'https://portal.example.com',
    token: TOKEN,
  });
  assert.equal((await tunnel.status()).state, REMOTE_ACCESS_STATE.STARTING);
  const status = await starting;
  assert.equal(status.state, REMOTE_ACCESS_STATE.ONLINE);
  assert.equal(status.url, 'https://portal.example.com');
  assert.equal(status.ready, true);
  assert.deepEqual(managed.starts, [setup('https://portal.example.com')]);
  assert.deepEqual(store.writes, [setup('https://portal.example.com')]);
});
void test('status reports whether a valid setup pair exists without exposing its credential', async () => {
  const empty = new ManagedTunnel(
    new ManagedDouble(),
    storeDouble(),
    '/synthetic-home',
  );
  assert.equal((await empty.status()).configured, false);
  const configured = new ManagedTunnel(
    new ManagedDouble(),
    storeDouble('https://saved.example.com'),
    '/synthetic-home',
  );
  const saved = await configured.status();
  assert.equal(saved.configured, true);
  assert.equal(JSON.stringify(saved).includes('synthetic-token-canary'), false);
  const firstUse = new ManagedTunnel(
    new ManagedDouble(),
    storeDouble(),
    '/synthetic-home',
  );
  await firstUse.enable({
    publicUrl: 'https://portal.example.com',
    token: TOKEN,
  });
  assert.equal((await firstUse.status()).configured, true);
});

void test('a saved-pair read failure marks setup unconfigured instead of keeping a stale configured cache', async () => {
  const pair = setup('https://saved.example.com');
  let reads = 0;
  const store = {
    writes: [] as Array<ReturnType<typeof setup>>,
    async read() {
      reads++;
      if (reads === 1) return pair;
      throw new Error('synthetic read failure');
    },
    async write(value: ReturnType<typeof setup>) {
      this.writes.push(value);
    },
  };
  const tunnel = new ManagedTunnel(
    new ManagedDouble(),
    store,
    '/synthetic-home',
  );
  assert.equal((await tunnel.status()).configured, true);
  const failed = await tunnel.enable();
  assert.equal(failed.state, REMOTE_ACCESS_STATE.ERROR);
  assert.equal(failed.configured, false);
  assert.equal((await tunnel.status()).configured, false);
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
  assert.deepEqual(store.writes, [setup('https://saved.example.com')]);
});
void test('connector acquisition failure maps to binary-missing and retry is manual', async () => {
  const managed = new ManagedDouble();
  const failure = new Error('start failed');
  Object.defineProperty(failure, 'code', { value: TUNNEL_CODES.ACQUIRE });
  managed.failWith = failure;
  const tunnel = new ManagedTunnel(managed, storeDouble(), '/synthetic-home');
  const failed = await tunnel.enable({
    publicUrl: 'https://portal.example.com',
    token: TOKEN,
  });
  assert.equal(failed.state, REMOTE_ACCESS_STATE.BINARY_MISSING);
  assert.equal(managed.starts.length, 1);
  managed.failWith = undefined;
  const retry = await tunnel.enable({
    publicUrl: 'https://portal.example.com',
    token: TOKEN,
  });
  assert.equal(retry.state, REMOTE_ACCESS_STATE.ONLINE);
  assert.equal(managed.starts.length, 2);
});
void test('disable waits for the supervised stop and exposes draining only during teardown', async () => {
  const managed = new ManagedDouble();
  const tunnel = new ManagedTunnel(managed, storeDouble(), '/synthetic-home');
  await tunnel.enable({
    publicUrl: 'https://portal.example.com',
    token: TOKEN,
  });
  let release = () => {};
  managed.stop = async () => {
    await new Promise<void>((resolve) => {
      release = resolve;
    });
    managed.state = PORTAL_STATES.STOPPED;
  };
  const stopping = tunnel.disable();
  assert.equal((await tunnel.status()).draining, true);
  assert.equal((await tunnel.status()).state, REMOTE_ACCESS_STATE.ONLINE);
  release();
  const stopped = await stopping;
  assert.equal(stopped.state, REMOTE_ACCESS_STATE.OFF);
  assert.equal(stopped.url, null);
  assert.equal(stopped.draining, false);
});

void test('disable invalidates a pending storage read before any worker fork', async () => {
  const managed = new ManagedDouble();
  let release = (_value: ReturnType<typeof setup> | undefined) => {};
  const read = new Promise<ReturnType<typeof setup> | undefined>((resolve) => {
    release = resolve;
  });
  const store = {
    writes: [] as Array<ReturnType<typeof setup>>,
    read: () => read,
    async write() {},
  };
  const tunnel = new ManagedTunnel(managed, store, '/synthetic-home');
  const enabling = tunnel.enable();
  await new Promise((resolve) => setImmediate(resolve));
  const stopped = await tunnel.disable();
  assert.equal(stopped.state, REMOTE_ACCESS_STATE.OFF);
  release(setup('https://late.example.com'));
  const finished = await enabling;
  assert.equal(finished.state, REMOTE_ACCESS_STATE.OFF);
  assert.equal(managed.starts.length, 0);
});
void test('saved configuration and crash reconciliation use the lifecycle error and retry path', async () => {
  const broken = {
    writes: [] as Array<ReturnType<typeof setup>>,
    async read(): Promise<ReturnType<typeof setup> | undefined> {
      throw new Error('synthetic malformed configuration');
    },
    async write() {},
  };
  const refused = new ManagedTunnel(
    new ManagedDouble(),
    broken,
    '/synthetic-home',
  );
  const failed = await refused.enable();
  assert.equal(failed.state, REMOTE_ACCESS_STATE.ERROR);
  const managed = new ManagedDouble();
  const tunnel = new ManagedTunnel(managed, storeDouble(), '/synthetic-home');
  await tunnel.enable({
    publicUrl: 'https://first.example.com',
    token: TOKEN,
  });
  managed.state = PORTAL_STATES.FAILED;
  const retry = tunnel.enable({
    publicUrl: 'https://first.example.com',
    token: TOKEN,
  });
  assert.equal((await retry).state, REMOTE_ACCESS_STATE.ONLINE);
  assert.equal(managed.starts.length, 2);
});
void test('an immediate retry status does not cancel a pending replacement', async () => {
  const managed = new ManagedDouble();
  let release = (_value: ReturnType<typeof setup> | undefined) => {};
  const read = new Promise<ReturnType<typeof setup> | undefined>((resolve) => {
    release = resolve;
  });
  const store = {
    writes: [] as Array<ReturnType<typeof setup>>,
    read: () => read,
    async write() {},
  };
  const tunnel = new ManagedTunnel(managed, store, '/synthetic-home');
  await tunnel.enable({
    publicUrl: 'https://first.example.com',
    token: TOKEN,
  });
  managed.state = PORTAL_STATES.FAILED;
  const retry = tunnel.enable({ token: 'synthetic-token-canary' });
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal((await tunnel.status()).state, REMOTE_ACCESS_STATE.STARTING);
  release(setup('https://saved.example.com'));
  assert.equal((await retry).state, REMOTE_ACCESS_STATE.ONLINE);
  assert.equal(managed.starts.length, 2);
  assert.deepEqual(managed.starts.at(-1), {
    publicUrl: 'https://saved.example.com',
    token: 'synthetic-token-canary',
  });
});

void test('a failed replacement becomes the saved retry origin', async () => {
  const managed = new ManagedDouble();
  const store = storeDouble();
  const tunnel = new ManagedTunnel(managed, store, '/synthetic-home');
  await tunnel.enable({
    publicUrl: 'https://first.example.com',
    token: TOKEN,
  });
  await tunnel.disable();
  managed.failWith = new Error('synthetic replacement failure');
  await tunnel.enable({
    publicUrl: 'https://replacement.example.com',
    token: TOKEN,
  });
  managed.failWith = undefined;
  const retried = await tunnel.enable();
  assert.equal(retried.state, REMOTE_ACCESS_STATE.ONLINE);
  assert.equal(retried.url, 'https://replacement.example.com');
  assert.equal(
    managed.starts.at(-1)?.publicUrl,
    'https://replacement.example.com',
  );
});
void test('a cancelled replacement cannot save its origin without replacing its credential', async () => {
  const managed = new ManagedDouble();
  let saved: ReturnType<typeof setup> | undefined;
  const writes: Array<ReturnType<typeof setup>> = [];
  let release = () => {};
  const store = {
    writes,
    async read() {
      return saved;
    },
    async write(next: ReturnType<typeof setup>) {
      writes.push(next);
      if (next.publicUrl === 'https://replacement.example.com')
        await new Promise<void>((resolve) => {
          release = resolve;
        });
      saved = next;
    },
  };
  const tunnel = new ManagedTunnel(managed, store, '/synthetic-home');
  await tunnel.enable({
    publicUrl: 'https://first.example.com',
    token: TOKEN,
  });
  await tunnel.disable();
  const replacement = tunnel.enable({
    publicUrl: 'https://replacement.example.com',
    token: 'replacement-token-canary',
  });
  await new Promise((resolve) => setImmediate(resolve));
  await tunnel.disable();
  release();
  await replacement;
  assert.equal(managed.starts.length, 1);
  const retry = await tunnel.enable();
  assert.equal(retry.url, 'https://replacement.example.com');
  assert.equal(retry.state, REMOTE_ACCESS_STATE.ONLINE);
  assert.equal(managed.starts.length, 2);
  assert.deepEqual(managed.starts.at(-1), {
    publicUrl: 'https://replacement.example.com',
    token: 'replacement-token-canary',
  });
});
void test('a cancelled retry cannot clear the next retry startup guard', async () => {
  const managed = new ManagedDouble();
  const reads: Array<(value: ReturnType<typeof setup> | undefined) => void> =
    [];
  const store = {
    writes: [] as Array<ReturnType<typeof setup>>,
    read: () =>
      new Promise<ReturnType<typeof setup> | undefined>((resolve) => {
        reads.push(resolve);
      }),
    async write() {},
  };
  const tunnel = new ManagedTunnel(managed, store, '/synthetic-home');
  await tunnel.enable({
    publicUrl: 'https://first.example.com',
    token: TOKEN,
  });
  managed.state = PORTAL_STATES.FAILED;
  managed.stop = async () => {};
  const first = tunnel.enable();
  await new Promise((resolve) => setImmediate(resolve));
  await tunnel.disable();
  const second = tunnel.enable();
  await new Promise((resolve) => setImmediate(resolve));
  reads[0]?.(setup('https://saved.example.com'));
  await first;
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal((await tunnel.status()).state, REMOTE_ACCESS_STATE.STARTING);
  reads[1]?.(setup('https://saved.example.com'));
  assert.equal((await second).state, REMOTE_ACCESS_STATE.ONLINE);
  assert.equal(managed.starts.length, 2);
});

void test('loss of connector readiness withdraws the copyable URL without hiding the process state', async () => {
  const managed = new ManagedDouble();
  const tunnel = new ManagedTunnel(managed, storeDouble(), '/synthetic-home');
  await tunnel.enable({
    publicUrl: 'https://portal.example.com',
    token: TOKEN,
  });
  tunnel.connectorReadiness(false);
  const unavailable = await tunnel.status();
  assert.equal(unavailable.state, REMOTE_ACCESS_STATE.ONLINE);
  assert.equal(unavailable.ready, false);
  assert.equal(unavailable.url, null);
  tunnel.connectorReadiness(true);
  assert.equal((await tunnel.status()).url, 'https://portal.example.com');
});
void test('the worker launch keeps the connector token out of argv and inside the private environment', () => {
  const input = {
    publicUrl: 'https://portal.example.com',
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
  let guideOpened = 0;
  const owner = {
    contents: {},
    mainFrame() {
      return this.contents;
    },
    destroyed() {
      return false;
    },
  };
  const handler = createRemoteAccessHandler(
    owner,
    tunnel,
    (value) => {
      copied.push(value);
    },
    () => {
      guideOpened++;
    },
  );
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
  const starting = await handler.run(event, [
    {
      action: REMOTE_ACCESS_ACTION.ENABLE,
      publicUrl: 'https://portal.example.com',
      token: TOKEN,
    },
  ]);
  assert.equal(starting.state, REMOTE_ACCESS_STATE.STARTING);
  assert.equal(starting.configured, true);
  const deadline = performance.now() + 1000;
  while (
    (await tunnel.status()).state !== REMOTE_ACCESS_STATE.ONLINE &&
    performance.now() < deadline
  )
    await new Promise((resolve) => setImmediate(resolve));
  assert.equal((await tunnel.status()).state, REMOTE_ACCESS_STATE.ONLINE);
  await handler.run(event, [{ action: REMOTE_ACCESS_ACTION.COPY_URL }]);
  assert.deepEqual(copied, ['https://portal.example.com/v1']);
  await handler.run(event, [{ action: REMOTE_ACCESS_ACTION.OPEN_GUIDE }]);
  assert.equal(guideOpened, 1);
});
void test('a stale configured refresh cannot overwrite a newer successful retry', async () => {
  const managed = new ManagedDouble();
  let saved: ReturnType<typeof setup> | undefined;
  let firstWrite = true;
  let firstRefresh = true;
  let refreshStarted = () => {};
  let releaseRefresh: (
    value: ReturnType<typeof setup> | undefined,
  ) => void = () => {};
  const refreshGate = new Promise<void>((resolve) => {
    refreshStarted = resolve;
  });
  const refreshRead = new Promise<ReturnType<typeof setup> | undefined>(
    (resolve) => {
      releaseRefresh = resolve;
    },
  );
  const store = {
    writes: [] as Array<ReturnType<typeof setup>>,
    async read() {
      if (firstRefresh) {
        firstRefresh = false;
        refreshStarted();
        return refreshRead;
      }
      return saved;
    },
    async write(next: ReturnType<typeof setup>) {
      this.writes.push(next);
      if (firstWrite) {
        firstWrite = false;
        throw new Error('synthetic first write failure');
      }
      saved = next;
    },
  };
  const tunnel = new ManagedTunnel(managed, store, '/synthetic-home');
  const first = tunnel.enable({
    publicUrl: 'https://first.example.com',
    token: TOKEN,
  });
  await refreshGate;
  await tunnel.disable();
  const retry = tunnel.enable({
    publicUrl: 'https://retry.example.com',
    token: 'retry-token-canary',
  });
  assert.equal((await retry).state, REMOTE_ACCESS_STATE.ONLINE);
  releaseRefresh(undefined);
  await first;
  const status = await tunnel.status();
  assert.equal(status.state, REMOTE_ACCESS_STATE.ONLINE);
  assert.equal(status.configured, true);
});

void test('a failed origin write prevents the replacement launch', async () => {
  const managed = new ManagedDouble();
  const store = {
    writes: [] as Array<ReturnType<typeof setup>>,
    async read() {
      return undefined;
    },
    async write() {
      throw new Error('synthetic storage failure');
    },
  };
  const tunnel = new ManagedTunnel(managed, store, '/synthetic-home');
  const failed = await tunnel.enable({
    publicUrl: 'https://replacement.example.com',
    token: 'replacement-token-canary',
  });
  assert.equal(failed.state, REMOTE_ACCESS_STATE.ERROR);
  assert.equal(failed.configured, false);
  assert.equal(managed.starts.length, 0);
  assert.equal(managed.stops, 0);
});

void test('a readiness withdrawal during startup is not overwritten by completion', async () => {
  const managed = new ManagedDouble();
  let release = () => {};
  let began = false;
  managed.start = async function (home, input) {
    began = true;
    await new Promise<void>((resolve) => {
      release = resolve;
    });
    return ManagedDouble.prototype.start.call(this, home, input);
  };
  const tunnel = new ManagedTunnel(managed, storeDouble(), '/synthetic-home');
  const opening = tunnel.enable({
    publicUrl: 'https://portal.example.com',
    token: TOKEN,
  });
  while (!began) await new Promise((resolve) => setImmediate(resolve));
  tunnel.connectorReadiness(false);
  release();
  const status = await opening;
  assert.equal(status.state, REMOTE_ACCESS_STATE.ONLINE);
  assert.equal(status.ready, false);
  assert.equal(status.url, null);
});

void test('a rejected replacement retries with its saved credential pair', async () => {
  const managed = new ManagedDouble();
  const store = storeDouble();
  const tunnel = new ManagedTunnel(managed, store, '/synthetic-home');
  await tunnel.enable({
    publicUrl: 'https://first.example.com',
    token: 'first-token-canary',
  });
  await tunnel.disable();
  managed.failWith = new Error('synthetic replacement rejection');
  await tunnel.enable({
    publicUrl: 'https://replacement.example.com',
    token: 'replacement-token-canary',
  });
  managed.failWith = undefined;
  const retry = await tunnel.enable();
  assert.equal(retry.state, REMOTE_ACCESS_STATE.ONLINE);
  assert.deepEqual(managed.starts.at(-1), {
    publicUrl: 'https://replacement.example.com',
    token: 'replacement-token-canary',
  });
});

void test('a cancelled partial setup cannot overwrite a newer saved pair', async () => {
  const managed = new ManagedDouble();
  const original = setup('https://first.example.com', 'first-token');
  let current: ReturnType<typeof setup> | undefined = original;
  let release = (_value: ReturnType<typeof setup> | undefined) => {};
  let reads = 0;
  const store = {
    writes: [] as Array<ReturnType<typeof setup>>,
    read: () => {
      reads += 1;
      if (reads > 1) return Promise.resolve(current);
      return new Promise<ReturnType<typeof setup> | undefined>((resolve) => {
        release = resolve;
      });
    },
    async write(next: ReturnType<typeof setup>) {
      store.writes.push(next);
      current = next;
    },
  };
  const tunnel = new ManagedTunnel(managed, store, '/synthetic-home');
  const older = tunnel.enable({ token: 'older-token' });
  await new Promise((resolve) => setImmediate(resolve));
  await tunnel.disable();
  const newer = await tunnel.enable(
    setup('https://newer.example.com', 'newer-token'),
  );
  assert.equal(newer.state, REMOTE_ACCESS_STATE.ONLINE);
  release(original);
  await older;
  await tunnel.disable();
  const retry = await tunnel.enable();
  assert.equal(retry.state, REMOTE_ACCESS_STATE.ONLINE);
  assert.deepEqual(
    managed.starts.at(-1),
    setup('https://newer.example.com', 'newer-token'),
  );
});

void test('a cancelled full setup write cannot overwrite a newer saved pair', async () => {
  const managed = new ManagedDouble();
  let current: ReturnType<typeof setup> | undefined;
  let release = () => {};
  let writingOlder = false;
  const store = {
    writes: [] as Array<ReturnType<typeof setup>>,
    async read() {
      return current;
    },
    async write(next: ReturnType<typeof setup>) {
      store.writes.push(next);
      if (next.publicUrl === 'https://older.example.com') {
        writingOlder = true;
        await new Promise<void>((resolve) => {
          release = resolve;
        });
      }
      current = next;
    },
  };
  const tunnel = new ManagedTunnel(managed, store, '/synthetic-home');
  const older = tunnel.enable(
    setup('https://older.example.com', 'older-token'),
  );
  while (!writingOlder) await new Promise((resolve) => setImmediate(resolve));
  await tunnel.disable();
  const newer = tunnel.enable(
    setup('https://newer.example.com', 'newer-token'),
  );
  await new Promise((resolve) => setImmediate(resolve));
  release();
  assert.equal((await newer).state, REMOTE_ACCESS_STATE.ONLINE);
  await older;
  await tunnel.disable();
  const retry = await tunnel.enable();
  assert.equal(retry.state, REMOTE_ACCESS_STATE.ONLINE);
  assert.deepEqual(
    managed.starts.at(-1),
    setup('https://newer.example.com', 'newer-token'),
  );
});
