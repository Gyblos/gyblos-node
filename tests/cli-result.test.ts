import assert from 'node:assert/strict';
import test from 'node:test';

import {
  CLI_FAILURE_CODES,
  CLI_RESULT_VERSION,
  failureDocument,
  successDocument,
  writeResult,
} from '@gyblos/node-app/cli-result';
import { EXIT } from '@gyblos/node-app/constants';

function capture() {
  const written: string[] = [];
  return {
    context: { stdout: (text: string) => void written.push(text) },
    written,
  };
}

void test('every CLI failure code carries a stable code and one remediation', () => {
  const entries = Object.values(CLI_FAILURE_CODES);
  assert.ok(entries.length > 0);
  for (const entry of entries) {
    assert.match(entry.code, /^CLI_[A-Z_]+$/);
    assert.ok(
      entry.remediation.length > 0,
      `missing remediation for ${entry.code}`,
    );
  }
});

void test('a success renders exactly one JSON document with the current version', () => {
  const { context, written } = capture();
  const exit = writeResult(context, successDocument({ sellers: 2 }));

  assert.equal(exit, EXIT.ok);
  assert.equal(written.length, 1);
  assert.deepEqual(JSON.parse(written[0] ?? ''), {
    ok: true,
    version: CLI_RESULT_VERSION,
    data: { sellers: 2 },
  });
});

void test('a failure renders exactly one JSON document and keeps the failure exit', () => {
  const { context, written } = capture();
  const exit = writeResult(
    context,
    failureDocument(
      CLI_FAILURE_CODES.CONFIG_MISSING,
      'the buyer config is missing',
    ),
  );

  assert.equal(exit, EXIT.failure);
  assert.equal(written.length, 1);
  const document = JSON.parse(written[0] ?? '');
  assert.equal(document.ok, false);
  assert.equal(document.code, CLI_FAILURE_CODES.CONFIG_MISSING.code);
  assert.equal(
    document.remediation,
    CLI_FAILURE_CODES.CONFIG_MISSING.remediation,
  );
});

void test('a provider URL in detail keeps its origin and drops the key and path', () => {
  const { context, written } = capture();
  writeResult(
    context,
    failureDocument(CLI_FAILURE_CODES.REMOTE_FAILED, 'the RPC call failed', {
      endpoint: 'https://user:SECRETKEY@rpc.example/v2/abc123',
      nested: ['https://rpc.example/v2/SECRETKEY'],
    }),
  );

  const rendered = written[0] ?? '';
  assert.ok(!rendered.includes('SECRETKEY'), rendered);
  assert.ok(!rendered.includes('/v2/'), rendered);
  assert.ok(rendered.includes('https://rpc.example'), rendered);
});
