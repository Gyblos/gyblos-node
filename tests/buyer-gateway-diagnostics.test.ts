import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdir, mkdtemp, readFile, rm, unlink } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';

import { startBuyerGateway } from '@gyblos/buyer/gateway-startup';
import { buyerGatewayLayout } from '@gyblos/config/home-gateway';
import type { DiagnosticRecord } from '@gyblos/runtime/diagnostics';
import {
  acquireProcessLock,
  ensurePrivateDirectory,
} from '@gyblos/runtime/private-file';

import { syntheticBuyer } from './support/buyer-gateway-upstream';

void test('gateway diagnostics discard private input and throwing sinks preserve the primary result', async (t) => {
  const directory = await mkdtemp(join(tmpdir(), 'gateway-diagnostics-'));
  const upstream = await syntheticBuyer();
  const records: DiagnosticRecord[] = [];
  const lines: string[] = [];
  const secret = 'private-canary';
  const key = 'gyb_' + 'Q'.repeat(43);
  const digest = (s: string) =>
    createHash('sha256').update(s).digest('hex').slice(0, 12);
  const gateway = await startBuyerGateway({
    environment: { GYBLOS_HOME: directory },
    port: 0,
    upstreamPort: upstream.port,
    diagnosticSink: (record: DiagnosticRecord) => {
      records.push(record);
      throw new Error(secret);
    },
    operatorLine: (line: string) => {
      lines.push(line);
      throw new Error(secret);
    },
  });
  t.after(async () => {
    await gateway.close();
    await upstream.close();
    await rm(directory, { recursive: true, force: true });
  });
  const bad = await fetch(gateway.url + '/v1/messages?' + secret, {
    method: 'POST',
    headers: { 'x-api-key': secret },
    body: secret,
  });
  assert.equal(bad.status, 401);
  await bad.arrayBuffer();
  const refused = await fetch(gateway.url + '/' + secret, {
    headers: { 'x-api-key': key },
  });
  assert.equal(refused.status, 404);
  await refused.arrayBuffer();
  const report = JSON.stringify({ lines, records });
  assert.ok(records.some((record) => record.code === 'GATEWAY_UNAUTHORIZED'));
  const valid = records.find((r) => r.code === 'GATEWAY_NOT_FOUND');
  assert.equal(valid?.statusClass, 4);
  assert.equal(valid?.keyDigestPrefix, digest(key));
  assert.equal((valid?.durationMs ?? -1) % 1000, 0);
  assert.equal(
    records.find((r) => r.code === 'GATEWAY_UNAUTHORIZED')?.keyDigestPrefix,
    undefined,
  );
  assert.ok(lines.some((line) => line.includes(digest(key))));
  assert.ok(lines.every((line) => line.length < 256));
  for (const value of [secret, key, digest(secret)])
    assert.equal(report.includes(value), false);
  assert.equal(upstream.forwarded().length, 0);
});

void test('header-size refusals preserve the native response and record only a catalog code', async (t) => {
  const directory = await mkdtemp(join(tmpdir(), 'gateway-parser-'));
  const upstream = await syntheticBuyer();
  const records: DiagnosticRecord[] = [];
  const gateway = await startBuyerGateway({
    environment: { GYBLOS_HOME: directory },
    port: 0,
    upstreamPort: upstream.port,
    timing: { maxHeaderBytes: 512 },
    diagnosticSink: (record) => {
      records.push(record);
    },
  });
  t.after(async () => {
    await gateway.close();
    await upstream.close();
    await rm(directory, { recursive: true, force: true });
  });
  const result = await fetch(gateway.url + '/healthz', {
    headers: { 'x-test': 'synthetic-header-canary'.repeat(80) },
  });
  assert.equal(result.status, 431);
  assert.equal(await result.text(), '');
  assert.ok(
    records.some(
      (r) => r.phase === 'transport' && r.code === 'GATEWAY_HEADERS_TOO_LARGE',
    ),
  );
  assert.equal(
    JSON.stringify(records).includes('synthetic-header-canary'),
    false,
  );
  assert.equal(upstream.forwarded().length, 0);
});

void test('startup reports lock acquisition failure', async (t) => {
  const directory = await mkdtemp(join(tmpdir(), 'gw-lock-'));
  const environment = { GYBLOS_HOME: directory };
  const layout = buyerGatewayLayout(environment);
  await ensurePrivateDirectory(layout.root);
  const lock = await acquireProcessLock(layout.lock);
  t.after(async () => {
    await lock.release();
    await rm(directory, { recursive: true, force: true });
  });
  const records: DiagnosticRecord[] = [];
  await assert.rejects(
    startBuyerGateway({
      environment,
      port: 0,
      diagnosticSink: (r) => records.push(r),
    }),
    /GATEWAY_ALREADY_RUNNING/,
  );
  assert.ok(records.some((r) => r.code === 'GATEWAY_ALREADY_RUNNING'));
});

void test('rollback records a lost lock while preserving the primary verification failure', async (t) => {
  const directory = await mkdtemp(join(tmpdir(), 'gw-rollback-'));
  const environment = { GYBLOS_HOME: directory };
  const layout = buyerGatewayLayout(environment);
  const upstream = await syntheticBuyer({ mode: 'silent' });
  t.after(async () => {
    await upstream.close();
    await rm(directory, { recursive: true, force: true });
  });
  const records: DiagnosticRecord[] = [];
  const start = startBuyerGateway({
    environment,
    port: 0,
    upstreamPort: upstream.port,
    timing: { probeMs: 400 },
    diagnosticSink: (r) => records.push(r),
  });
  while (!upstream.received.length)
    await new Promise((resolve) => setTimeout(resolve, 5));
  await unlink(layout.lock);
  await assert.rejects(start, /GATEWAY_UPSTREAM_UNVERIFIED/);
  assert.ok(records.some((r) => r.code === 'GATEWAY_LOCK_RELEASE_FAILED'));
});

void test('private state write failure is diagnosed and repaired while dispatch completes', async (t) => {
  const directory = await mkdtemp(join(tmpdir(), 'gw-repair-'));
  const environment = { GYBLOS_HOME: directory };
  const layout = buyerGatewayLayout(environment);
  const upstream = await syntheticBuyer();
  const records: DiagnosticRecord[] = [];
  const gateway = await startBuyerGateway({
    environment,
    port: 0,
    upstreamPort: upstream.port,
    diagnosticSink: (r) => records.push(r),
  });
  t.after(async () => {
    await rm(layout.state, { recursive: true, force: true });
    await gateway.close().catch(() => undefined);
    await upstream.close();
    await rm(directory, { recursive: true, force: true });
  });
  await unlink(layout.state);
  await mkdir(layout.state);
  const result = await fetch(gateway.url + '/v1/models', {
    headers: { 'x-api-key': 'gyb_' + 'X'.repeat(43) },
  });
  assert.equal(result.status, 200);
  await result.text();
  await new Promise((resolve) => setTimeout(resolve, 1600));
  assert.ok(records.some((r) => r.code === 'GATEWAY_STATE_WRITE_FAILED'));
  await rm(layout.state, { recursive: true });
  await new Promise((resolve) => setTimeout(resolve, 1500));
  const state: unknown = JSON.parse(await readFile(layout.state, 'utf8'));
  assert.ok(
    state &&
      typeof state === 'object' &&
      'inFlight' in state &&
      state.inFlight === 0,
  );
});
