import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import test from 'node:test';

import { parse } from 'yaml';

import { isRecord } from './boundaries/graph';

void test('the hosted buyer socket resolves in a clean frozen Gateway installation', () => {
  const lock: unknown = parse(
    readFileSync(join(import.meta.dirname, '..', 'pnpm-lock.yaml'), 'utf8'),
  );
  assert.ok(isRecord(lock) && isRecord(lock.importers));
  const gateway = lock.importers['apps/gateway'];
  assert.ok(isRecord(gateway) && isRecord(gateway.dependencies));
  const socket = gateway.dependencies.ws;
  assert.ok(isRecord(socket) && typeof socket.version === 'string');
  const entry = 'ws@' + socket.version;
  assert.ok(isRecord(lock.packages) && isRecord(lock.snapshots));
  assert.ok(Object.hasOwn(lock.packages, entry), 'Missing package ' + entry);
  assert.ok(Object.hasOwn(lock.snapshots, entry), 'Missing snapshot ' + entry);
});
