import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs, {mkdtemp, rm, unlink} from 'node:fs/promises';
import {syncBuiltinESMExports} from 'node:module';
import { request } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';

import { GATEWAY_LIMITS } from '@gyblos/buyer/gateway-constants';
import { startBuyerGateway } from '@gyblos/buyer/gateway-startup';
import { buyerGatewayStatus } from '@gyblos/buyer/gateway-status';
import { buyerGatewayLayout } from '@gyblos/config/home-gateway';
import {
  ensurePrivateDirectory,
  writePrivateFile,
} from '@gyblos/runtime/private-file';

import {
  gatewayLatch,
  syntheticBuyer,
  unusedPort,
} from './support/buyer-gateway-upstream';

void test('unverified keys share an address bucket and verified keys keep their own rate', async (t) => {
  const directory = await mkdtemp(join(tmpdir(), 'gateway-limits-'));
  const upstream = await syntheticBuyer();
  const gateway = await startBuyerGateway({
    environment: { GYBLOS_HOME: directory },
    port: 0,
    upstreamPort: upstream.port,
  });
  t.after(async () => {
    gateway.force();
    await gateway.close();
    await upstream.close();
    await rm(directory, { recursive: true, force: true });
  });
  const key = 'gyb_' + 'A'.repeat(43);
  const call = async (token: string) => {
    const res = await fetch(gateway.url + '/v1/models', {
      headers: { 'x-api-key': token },
    });
    await res.arrayBuffer();
    return res.status;
  };
  assert.equal(await call(key), 200);
  upstream.setHandler((req, res) => {
    res
      .writeHead(req.headers.authorization === 'Bearer ' + key ? 200 : 401)
      .end();
  });
  const other = 'gyb_' + 'B'.repeat(43);
  for (let i = 0; i < 9; i++) assert.equal(await call(other), 401);
  assert.equal(await call(other), 429);
  assert.equal(await call(key), 200);
  assert.equal(upstream.forwarded().length, 11);
});

void test('two calls per key and three global calls hold their slots until completion', async (t) => {
  const directory = await mkdtemp(join(tmpdir(), 'gateway-concurrency-'));
  const upstream = await syntheticBuyer();
  const gateway = await startBuyerGateway({
    environment: { GYBLOS_HOME: directory },
    port: 0,
    upstreamPort: upstream.port,
  });
  const pending: (() => void)[] = [];
  let notify: (() => void) | undefined;
  upstream.setHandler((_request, response) => {
    pending.push(() => response.end('ok'));
    notify?.();
  });
  t.after(async () => {
    for (const finish of pending) finish();
    gateway.force();
    await gateway.close();
    await upstream.close();
    await rm(directory, { recursive: true, force: true });
  });
  const call = (letter: string) =>
    fetch(gateway.url + '/v1/responses', {
      method: 'POST',
      headers: { 'x-api-key': 'gyb_' + letter.repeat(43) },
      body: '{}',
    });
  async function hold(letter: string) {
    const arrived = new Promise<void>((resolve) => {
      notify = resolve;
    });
    const result = call(letter);
    await arrived;
    return { result };
  }
  const a = await hold('A');
  const b = await hold('A');
  const limited = await call('A');
  assert.equal(limited.status, 429);
  assert.match(await limited.text(), /GATEWAY_CONCURRENCY_LIMITED/);
  const c = await hold('B');
  const busy = await call('C');
  assert.equal(busy.status, 429);
  assert.match(await busy.text(), /GATEWAY_BUSY/);
  assert.equal(upstream.forwarded().length, 3);
  for (const finish of pending) finish();
  for (const held of [a, b, c])
    assert.equal(await (await held.result).text(), 'ok');
});

void test(
  'private status reports an in-flight dispatch even while the listener drains',
  { timeout: 15_000 },
  async (t) => {
    const directory = await mkdtemp(join(tmpdir(), 'gateway-status-'));
    const environment = { GYBLOS_HOME: directory };
    const upstream = await syntheticBuyer();
    const gateway = await startBuyerGateway({
      environment,
      port: 0,
      upstreamPort: upstream.port,
    });
    let finish: (() => void) | undefined;
    upstream.setHandler((_req, res) => {
      res.writeHead(200, { 'content-type': 'text/event-stream' });
      res.write('data: hello\n\n');
      finish = () => res.end();
    });
    t.after(async () => {
      finish?.();
      await gateway.close();
      await upstream.close();
      await rm(directory, { recursive: true, force: true });
    });
    const response = await fetch(gateway.url + '/v1/messages', {
      method: 'POST',
      headers: { 'x-api-key': 'gyb_' + 'C'.repeat(43) },
      body: '{}',
    });
    const closing = gateway.close();
    const deadline = performance.now() + 4_000;
    for (;;) {
      const status = await buyerGatewayStatus(environment);
      if (
        status.running &&
        'draining' in status &&
        status.draining &&
        'inFlight' in status &&
        status.inFlight === 1
      )
        break;
      assert.ok(
        performance.now() < deadline,
        'status did not report the active drain',
      );
      await new Promise((resolve) => setTimeout(resolve, 50));
    }
    assert.ok(finish);
    finish();
    await response.arrayBuffer();
    await closing;
    assert.deepEqual(await buyerGatewayStatus(environment), { running: false });
  },
);

async function limitedGateway(t: test.TestContext) {
  const directory = await mkdtemp(join(tmpdir(), 'gateway-bounds-'));
  const upstream = await syntheticBuyer();
  const gateway = await startBuyerGateway({
    environment: { GYBLOS_HOME: directory },
    port: 0,
    upstreamPort: upstream.port,
  });
  t.after(async () => {
    gateway.force();
    await gateway.close();
    await upstream.close();
    await rm(directory, { recursive: true, force: true });
  });
  return { upstream, gateway };
}

void test('idle address expiry removes an unused identity while the gateway is quiet', async (t) => {
  const original = GATEWAY_LIMITS.idleMs;
  Object.assign(GATEWAY_LIMITS, { idleMs: 30 });
  t.after(() => {
    Object.assign(GATEWAY_LIMITS, { idleMs: original });
  });
  const { gateway } = await limitedGateway(t);
  const address = '192.0.2.15';
  const deleted: number[] = [];
  const remove = Map.prototype.delete;
  t.mock.method(
    Map.prototype,
    'delete',
    function (this: Map<unknown, unknown>, id: unknown) {
      if (id === address) deleted.push(1);
      return remove.call(this, id);
    },
  );
  const result = await fetch(gateway.url + '/healthz', {
    headers: { 'x-forwarded-for': address },
  });
  await result.text();
  deleted.length = 0;
  await new Promise((resolve) => setTimeout(resolve, 150));
  assert.ok(deleted.length);
});

void test('a saved snapshot with a reused live PID cannot prove gateway activity', async (t) => {
  const directory = await mkdtemp(join(tmpdir(), 'gateway-stale-'));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const environment = { GYBLOS_HOME: directory };
  const layout = buyerGatewayLayout(environment);
  await ensurePrivateDirectory(layout.root);
  const port = await unusedPort();
  await writePrivateFile(
    layout.state,
    JSON.stringify({
      version: 1,
      pid: process.pid,
      ready: true,
      draining: false,
      inFlight: 0,
      port,
      upstreamPort: port,
    }),
    4096,
  );
  const result = await buyerGatewayStatus(environment);
  assert.equal(result.running, null);
  assert.ok(!('inFlight' in result));
});

void test('a valid key accounts for route and Origin refusals without replacing their codes', async (t) => {
  const { gateway } = await limitedGateway(t);
  const burst = GATEWAY_LIMITS.key.burst;
  Object.assign(GATEWAY_LIMITS.key, { burst: 0 });
  t.after(() => {
    Object.assign(GATEWAY_LIMITS.key, { burst });
  });
  const headers = { 'x-api-key': 'gyb_' + 'R'.repeat(43) };
  assert.equal(
    (await fetch(gateway.url + '/v1/models', { headers })).status,
    200,
  );
  assert.equal(
    (await fetch(gateway.url + '/unknown', { headers })).status,
    404,
  );
  assert.equal(
    (
      await fetch(gateway.url + '/v1/models', {
        headers: { ...headers, origin: 'null' },
      })
    ).status,
    403,
  );
});

void test('the body budget stays reserved through forwarding and releases after completion', async (t) => {
  const previous = GATEWAY_LIMITS.bodyBytes;
  Object.assign(GATEWAY_LIMITS, { bodyBytes: 8 });
  t.after(() => {
    Object.assign(GATEWAY_LIMITS, { bodyBytes: previous });
  });
  const { gateway, upstream } = await limitedGateway(t);
  const arrival = gatewayLatch<void>();
  const release = gatewayLatch<void>();
  upstream.setHandler(async (_req, res) => {
    arrival.resolve();
    await release.promise;
    res.end('ok');
  });
  const send = () =>
    fetch(gateway.url + '/v1/messages/count_tokens', {
      method: 'POST',
      headers: { 'x-api-key': 'gyb_' + 'B'.repeat(43) },
      body: '12345678',
    });
  const first = send();
  await arrival.promise;
  const second = send();
  const timeout = setTimeout(release.resolve, 300);
  try {
    assert.equal((await second).status, 429);
  } finally {
    clearTimeout(timeout);
    release.resolve();
    await (await first).text();
  }
  assert.equal((await send()).status, 200);
});

void test('activity stays unknown when a gateway instance has stopped updating its state', async (t) => {
  const directory = await mkdtemp(join(tmpdir(), 'gateway-unknown-'));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const environment = { GYBLOS_HOME: directory };
  const layout = buyerGatewayLayout(environment);
  await ensurePrivateDirectory(layout.root);
  const port = await unusedPort();
  await writePrivateFile(
    layout.state,
    JSON.stringify({
      version: 1,
      instance: 'a9849a90-83d6-4506-80d6-f998aa0998ee',
      sequence: 1,
      writtenAt: 0,
      pid: process.pid,
      ready: true,
      draining: false,
      inFlight: 0,
      port,
      upstreamPort: port,
    }),
    4096,
  );
  const result = await buyerGatewayStatus(environment);
  assert.deepEqual(result, { running: null });
});

void test('fragmented input is forwarded once with its exact bytes', async (t) => {
  const { gateway, upstream } = await limitedGateway(t);
  await new Promise<void>((resolve, reject) => {
    const outgoing = request(
      gateway.url + '/v1/messages/count_tokens',
      { method: 'POST', headers: { 'x-api-key': 'gyb_' + 'F'.repeat(43) } },
      (incoming) => {
        incoming.on('error', reject);
        incoming.on('end', resolve);
        incoming.resume();
      },
    );
    outgoing.on('error', reject);
    outgoing.write('first', () => outgoing.end(' last'));
  });
  assert.deepEqual(
    upstream.forwarded().map((item) => item.body.toString()),
    ['first last'],
  );
});

void test('idle expiry respects lockouts and capacity evicts the least recently used identity', async (t) => {
  const saved = { ...GATEWAY_LIMITS };
  Object.assign(GATEWAY_LIMITS, {
    addressEntries: 2,
    idleMs: 15,
    failures: 1,
    lockMs: 3000,
  });
  t.after(() => {
    Object.assign(GATEWAY_LIMITS, saved);
  });
  const { gateway, upstream } = await limitedGateway(t);
  upstream.setHandler((_req, res) => {
    res.writeHead(401).end();
  });
  const send = async (address: string) => {
    const res = await fetch(gateway.url + '/v1/models', {
      headers: {
        'x-api-key': 'gyb_' + 'F'.repeat(43),
        'x-forwarded-for': address,
      },
    });
    await res.text();
    return res.status;
  };
  assert.equal(await send('192.0.2.1'), 401);
  await new Promise((resolve) => setTimeout(resolve, 60));
  assert.equal(await send('192.0.2.1'),429);
  assert.equal(await send('192.0.2.2'),401);
  assert.equal(await send('192.0.2.3'),401);
  assert.equal(await send('192.0.2.2'),429);
  assert.equal(upstream.forwarded().length,3);
});

void test('missing state during an active dispatch leaves activity unknown', async(t)=>{
  const directory = await mkdtemp(join(tmpdir(),'gateway-missing-'));
  const environment={GYBLOS_HOME:directory};
  const upstream=await syntheticBuyer();
  const gateway=await startBuyerGateway({environment,port:0,upstreamPort:upstream.port});
  const arrived=gatewayLatch<void>();
  const finish=gatewayLatch<void>();
  upstream.setHandler(async (_req,res)=>{arrived.resolve();await finish.promise;res.end('done');});
  const call=fetch(gateway.url+'/v1/models',{headers:{'x-api-key':'gyb_'+'M'.repeat(43)}});
  const state=buyerGatewayLayout(environment).state;
  try {
    await arrived.promise;
    const saved=await fs.readFile(state,'utf8');
    await unlink(state);
    try {assert.deepEqual(await buyerGatewayStatus(environment),{running:null});} finally {await writePrivateFile(state,saved,4096);}
  } finally {
    finish.resolve();await (await call).text();await gateway.close();await upstream.close();await rm(directory,{recursive:true,force:true});
  }
});

void test('legacy state cannot identify a service on a reused port',async(t)=>{
  const directory=await mkdtemp(join(tmpdir(),'gateway-legacy-'));
  const environment={GYBLOS_HOME:directory};
  const upstream=await syntheticBuyer({mode:'free'});
  t.after(async()=>{await upstream.close();await rm(directory,{recursive:true,force:true});});
  const layout=buyerGatewayLayout(environment);
  await ensurePrivateDirectory(layout.root);
  await writePrivateFile(layout.state,JSON.stringify({version:1,port:upstream.port,upstreamPort:upstream.port}),4096);
  assert.deepEqual(await buyerGatewayStatus(environment),{running:null});
  assert.equal(upstream.received.length,0);
});

void test('status retries a snapshot replaced during the initial private-file check',async(t)=>{
  const directory=await mkdtemp(join(tmpdir(),'gateway-replace-'));
  const environment={GYBLOS_HOME:directory};
  const upstream=await syntheticBuyer();
  const gateway=await startBuyerGateway({environment,port:0,upstreamPort:upstream.port});
  t.after(async()=>{await gateway.close();await upstream.close();await rm(directory,{recursive:true,force:true});});
  const state=buyerGatewayLayout(environment).state;
  const saved=await fs.readFile(state,'utf8');
  const lstat=fs.lstat;
  let replaced=false;
  const mock=t.mock.method(fs,'lstat',async(...args:Parameters<typeof lstat>)=>{
    if(!replaced && args[0]===state){replaced=true;await writePrivateFile(state,saved,4096);}
    return Reflect.apply(lstat,fs,args);
  });
  syncBuiltinESMExports();
  try {assert.equal((await buyerGatewayStatus(environment)).running,true);assert.ok(replaced);}
  finally{mock.mock.restore();syncBuiltinESMExports();}
});

void test('instance initialization failure leaves the gateway home available for another start',async(t)=>{
  const directory=await mkdtemp(join(tmpdir(),'gateway-instance-'));
  const environment={GYBLOS_HOME:directory};
  const upstream=await syntheticBuyer();
  t.after(async()=>{await upstream.close();await rm(directory,{recursive:true,force:true});});
  const options={environment,port:0,upstreamPort:upstream.port};
  const original=crypto.randomUUID;
  const fault=t.mock.method(crypto,'randomUUID',()=>{
    if(new Error().stack?.includes('gatewayStateFile')) throw new Error('synthetic initialization failure');
    return original();
  });
  syncBuiltinESMExports();
  try {await assert.rejects(startBuyerGateway(options));}
  finally{fault.mock.restore();syncBuiltinESMExports();}
  const gateway=await startBuyerGateway(options);
  await gateway.close();
});
