import assert from 'node:assert/strict';
import test from 'node:test';

import {
  CLI_FAILURE_CODES,
  CLI_RESULT_VERSION,
  failureDocument,
  successDocument,
  writeResult,
  writeResultLine,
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

void test('a failure message is redacted like every other string', () => {
  const { context, written } = capture();
  writeResult(
    context,
    failureDocument(
      CLI_FAILURE_CODES.REMOTE_FAILED,
      'the call to https://rpc.example/v2/SECRETKEY failed',
    ),
  );

  const rendered = written[0] ?? '';
  assert.ok(!rendered.includes('SECRETKEY'), rendered);
  assert.ok(rendered.includes('https://rpc.example'), rendered);
});

void test('a URL inside prose keeps the surrounding text', () => {
  const { context, written } = capture();
  writeResult(
    context,
    successDocument({
      log: 'request failed at https://rpc.example/v2/KEY (retry 2)',
    }),
  );

  const rendered = written[0] ?? '';
  assert.ok(!rendered.includes('/v2/'), rendered);
  assert.ok(rendered.includes('request failed at'), rendered);
  assert.ok(rendered.includes('(retry 2)'), rendered);
});

void test('atomic amounts and timestamps survive the renderer', () => {
  const { context, written } = capture();
  writeResult(
    context,
    successDocument({ lamports: 1_000_000_000n, at: new Date(0) }),
  );

  assert.deepEqual(JSON.parse(written[0] ?? ''), {
    ok: true,
    version: CLI_RESULT_VERSION,
    data: { lamports: '1000000000', at: '1970-01-01T00:00:00.000Z' },
  });
});

void test('data the renderer cannot serialize becomes an UNEXPECTED failure', () => {
  const { context, written } = capture();
  const loop: Record<string, unknown> = { name: 'loop' };
  loop.self = loop;

  const exit = writeResult(context, successDocument(loop));

  assert.equal(exit, EXIT.failure);
  assert.equal(written.length, 1);
  assert.equal(
    JSON.parse(written[0] ?? '').code,
    CLI_FAILURE_CODES.UNEXPECTED.code,
  );
});

void test('a success with no payload still carries the declared data key', () => {
  const { context, written } = capture();
  writeResult(context, successDocument(undefined));

  const document = JSON.parse(written[0] ?? '');
  assert.equal(document.ok, true);
  assert.equal(document.data, null);
});

void test('an endpoint used as a map key is redacted like any other string', () => {
  const { context, written } = capture();
  writeResult(
    context,
    successDocument({ 'https://rpc.example/v2/SECRETKEY': { calls: 1 } }),
  );

  const rendered = written[0] ?? '';
  assert.ok(!rendered.includes('SECRETKEY'), rendered);
  assert.ok(!rendered.includes('/v2/'), rendered);
  assert.ok(rendered.includes('https://rpc.example'), rendered);
});

void test('the caller-supplied failure exit is returned unchanged', () => {
  const { context } = capture();
  assert.equal(
    writeResult(
      context,
      failureDocument(CLI_FAILURE_CODES.INTERRUPTED, 'the run was stopped'),
      EXIT.interrupted,
    ),
    EXIT.interrupted,
  );
});

void test('a failure keeps its own code when only the detail cannot serialize', () => {
  const loop: Record<string, unknown> = {};
  loop.self = loop;
  const { context, written } = capture();
  const exit = writeResult(
    context,
    failureDocument(
      CLI_FAILURE_CODES.REMOTE_FAILED,
      'the RPC call failed',
      loop,
    ),
    42,
  );

  const document = JSON.parse(written[0] ?? '');
  assert.equal(exit, 42);
  assert.equal(document.code, CLI_FAILURE_CODES.REMOTE_FAILED.code);
  assert.equal(document.detail, undefined);
});

void test('punctuation next to a URL survives redaction', () => {
  const { context, written } = capture();
  writeResult(
    context,
    successDocument({
      log: 'see https://rpc.example/v2/KEY. ok (https://rpc.example/v2/A)',
    }),
  );

  assert.equal(
    JSON.parse(written[0] ?? '').data.log,
    'see https://rpc.example <path hidden>. ok (https://rpc.example <path hidden>)',
  );
});

void test('a non-http scheme is hidden whole instead of rendering as null', () => {
  const { context, written } = capture();
  writeResult(
    context,
    successDocument({ log: 'the file file:///home/u/.local/keys failed' }),
  );

  const log = JSON.parse(written[0] ?? '').data.log;
  assert.ok(!log.includes('.local'), log);
  assert.ok(!log.includes('null'), log);
  assert.ok(log.includes('<url hidden>'), log);
});

void test('the wire version is pinned to one the document contract names', () => {
  assert.equal(CLI_RESULT_VERSION, 1);
});

void test('the registry holds one entry per code and each key matches its code', () => {
  const entries = Object.entries(CLI_FAILURE_CODES);
  const codes = entries.map(([, entry]) => entry.code);

  assert.equal(new Set(codes).size, codes.length);
  for (const [key, entry] of entries) {
    assert.equal(
      entry.code,
      `CLI_${key}`,
      `key ${key} disagrees with its code`,
    );
  }
});

void test('a failure document keeps the message it was given', () => {
  const { context, written } = capture();
  writeResult(
    context,
    failureDocument(
      CLI_FAILURE_CODES.CONFIG_MISSING,
      'the buyer config is missing',
    ),
  );

  assert.equal(
    JSON.parse(written[0] ?? '').message,
    'the buyer config is missing',
  );
});

void test('redaction stays linear on a long run of URL-shaped characters', () => {
  const started = Date.now();
  writeResult(
    { stdout: () => undefined },
    successDocument('a.'.repeat(100_000) + ':'),
  );

  assert.ok(Date.now() - started < 2_000);
});

void test('a URL object and a class instance are redacted like a plain string', () => {
  class Connection {
    readonly url = 'https://rpc.example/v2/SECRETKEY';
  }
  const { context, written } = capture();
  writeResult(
    context,
    successDocument({
      endpoint: new URL('https://user:SECRETKEY@rpc.example/v2/KEY'),
      connection: new Connection(),
      body: { toJSON: () => ({ href: 'https://rpc.example/v2/SECRETKEY' }) },
    }),
  );

  const rendered = written[0] ?? '';
  assert.ok(!rendered.includes('SECRETKEY'), rendered);
  assert.ok(!rendered.includes('/v2/'), rendered);
});

void test('two endpoints that redact to the same origin both survive', () => {
  const { context, written } = capture();
  writeResult(
    context,
    successDocument({
      'https://a.example/v2/K1': 1,
      'https://a.example/v2/K2': 2,
    }),
  );

  const data = JSON.parse(written[0] ?? '').data;
  assert.deepEqual(Object.values(data).sort(), [1, 2]);
  assert.equal(Object.keys(data).length, 2);
});

void test('the line renderer hardens one document onto one line', () => {
  const { context, written } = capture();
  const exit = writeResultLine(
    context,
    successDocument({
      endpoint: 'https://user:SECRETKEY@rpc.example/v2/KEY',
      log: 'the file file:///home/u/.local/keys failed',
    }),
  );

  assert.equal(exit, EXIT.ok);
  assert.equal(written.length, 1);
  const rendered = written[0] ?? '';
  assert.equal(rendered.trimEnd().split('\n').length, 1);
  assert.ok(!rendered.includes('SECRETKEY'), rendered);
  assert.ok(!rendered.includes('.local'), rendered);
  assert.deepEqual(JSON.parse(rendered), {
    ok: true,
    version: CLI_RESULT_VERSION,
    data: {
      endpoint: 'https://rpc.example <path hidden>',
      log: 'the file <url hidden> failed',
    },
  });
});

void test('a failure line keeps its own code when only the detail cannot serialize', () => {
  const loop: Record<string, unknown> = {};
  loop.self = loop;
  const { context, written } = capture();
  const exit = writeResultLine(
    context,
    failureDocument(CLI_FAILURE_CODES.REMOTE_FAILED, 'the call failed', loop),
    42,
  );

  assert.equal(exit, 42);
  const document = JSON.parse(written[0] ?? '');
  assert.equal(document.ok, false);
  assert.equal(document.code, CLI_FAILURE_CODES.REMOTE_FAILED.code);
  assert.equal(document.detail, undefined);
});
