import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';

import { startBuyerGateway } from '@gyblos/buyer/gateway-startup';
import type { DiagnosticRecord } from '@gyblos/runtime/diagnostics';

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
