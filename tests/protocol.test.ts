import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import test from 'node:test';

import ts from 'typescript';

import applicationManifest from '@gyblos/core/package.json' with { type: 'json' };
import {
  canonicalJson,
  ENGINE_DONE_REASONS,
  inferenceWireUsage,
  PROTOCOL_ERROR_CODES,
  ProtocolError,
  sign,
  signingBytes,
  verify,
  type EngineUsage,
  type EngineWireUsage,
} from '@gyblos/protocol';
import protocolManifest from '@gyblos/protocol/package.json' with { type: 'json' };
import discovery from '@gyblos/protocol/vectors/public-discovery-v1.json' with { type: 'json' };

const EXPECTED_ERROR_CODES = [
  'AMOUNT_MISMATCH',
  'BAD_USAGE',
  'BUYER_BUSY',
  'BUYER_DELTA',
  'BUYER_GAS',
  'CHANNEL_NOT_DISTRIBUTED',
  'INSUFFICIENT_EXACT_USDC',
  'INSUFFICIENT_INFERENCE_ESCROW',
  'INVALID_TOKENIZER_PROFILE',
  'MISSING_EVIDENCE',
  'MISSING_TRANSACTIONS',
  'NEEDS_CIRCLE_USDC',
  'NEEDS_SOL',
  'NEEDS_TOKENS',
  'NO_PUBLIC_FACILITATOR',
  'PAID_REQUEST_FAILED',
  'PORT_BUSY',
  'PROGRAM_UNAVAILABLE',
  'PUBLIC_OUTCOME_UNCERTAIN',
  'PUBLIC_PROVIDERS_REJECTED',
  'RPC_ERROR',
  'RPC_HTTP',
  'SELLER_DELTA',
  'SUPPORT_CHANGED',
  'TRANSACTION_FAILED',
  'TRANSACTION_UNKNOWN',
  'UNCONFIRMED_INFERENCE_DEPOSIT',
  'UNRESOLVED_ATTEMPT',
  'UNRESOLVED_EXACT',
  'UNSUPPORTED_TOKEN_INSTRUCTION',
  'UNTRUSTED_EXACT_TERMS',
  'UNTRUSTED_RECEIPT',
  'UNTRUSTED_TERMS',
  'WRONG_CLUSTER',
];

const vector =
  discovery.vectors[0] ?? assert.fail('public discovery vector missing');

void test('SDK-independent signing uses the exact domain bytes and rejects a different domain or payload', async () => {
  const keys = await crypto.subtle.generateKey({ name: 'Ed25519' }, true, [
    'sign',
    'verify',
  ]);
  const publicKey = new Uint8Array(
    await crypto.subtle.exportKey('raw', keys.publicKey),
  );
  assert.equal(canonicalJson(vector.record), vector.canonicalJson);
  assert.equal(
    Buffer.from(signingBytes(vector.domain, vector.record)).toString('hex'),
    vector.signingBytesHex,
  );
  const signature = await sign(vector.domain, vector.record, async (bytes) => {
    assert.equal(Buffer.from(bytes).toString('hex'), vector.signingBytesHex);
    return new Uint8Array(
      await crypto.subtle.sign('Ed25519', keys.privateKey, bytes),
    );
  });
  const mutableSignature = Uint8Array.from(signature);
  assert.equal(
    await verify(vector.domain, vector.record, publicKey, mutableSignature),
    true,
  );
  assert.equal(
    await verify(
      'gyblos/another-kind/v1\n',
      vector.record,
      publicKey,
      mutableSignature,
    ),
    false,
  );
  assert.equal(
    await verify(
      vector.domain,
      { ...vector.record, expiresAt: vector.record.expiresAt + 1 },
      publicKey,
      mutableSignature,
    ),
    false,
  );
  const failure = new Error('synthetic signer failure');
  await assert.rejects(
    sign(vector.domain, vector.record, async () => {
      throw failure;
    }),
    (error) => error === failure,
  );
});

void test('canonical encoding preserves legacy integer/string, UTF-16 key order and rejection rules', () => {
  assert.equal(
    canonicalJson({ z: [null, true, '1'], a: { '2': 'two', '10': 'ten' } }),
    '{"a":{"10":"ten","2":"two"},"z":[null,true,"1"]}',
  );
  assert.equal(
    canonicalJson({ '\ue000': 1, '😀': 2, a: 3 }),
    '{"a":3,"😀":2,"\ue000":1}',
  );
  assert.equal(
    canonicalJson({
      ceiling: '10000',
      issuedAt: 1761000000000,
      negative: -1,
      zero: -0,
    }),
    '{"ceiling":"10000","issuedAt":1761000000000,"negative":-1,"zero":0}',
  );
  for (const value of [
    undefined,
    1.5,
    NaN,
    Infinity,
    Number.MAX_SAFE_INTEGER + 1,
    1n,
    Symbol('synthetic'),
    () => {},
  ])
    assert.throws(
      () => canonicalJson(value),
      /^Error: Unsupported signed offer value\.$/,
    );
});

void test('protocol errors retain one constructor, catalog and Error serialization', () => {
  const error = new ProtocolError(
    PROTOCOL_ERROR_CODES.BAD_USAGE,
    'synthetic error',
  );
  assert.ok(error instanceof ProtocolError && error instanceof Error);
  assert.equal(error.name, 'Error');
  assert.equal(error.message, 'synthetic error');
  assert.deepEqual(Object.keys(error), ['code']);
  assert.equal(JSON.stringify(error), '{"code":"BAD_USAGE"}');
  assert.deepEqual(Object.values(PROTOCOL_ERROR_CODES), EXPECTED_ERROR_CODES);
});

void test('engine completion reasons and separate domain/wire usage contracts keep their values', () => {
  assert.deepEqual(ENGINE_DONE_REASONS, { STOP: 'stop', LENGTH: 'length' });
  const domain: EngineUsage = {
    inputTokens: 1,
    outputTokens: 2,
    totalDurationNs: 3,
    loadDurationNs: 4,
    inputDurationNs: 5,
    outputDurationNs: 6,
  };
  const wire: EngineWireUsage = inferenceWireUsage(domain);
  assert.deepEqual(wire, {
    prompt_eval_count: 1,
    eval_count: 2,
    total_duration: 3,
    load_duration: 4,
    prompt_eval_duration: 5,
    eval_duration: 6,
  });
});

void test('protocol has no SDK dependencies and application imports neither payment nor engine adapters', () => {
  assert.ok(!('dependencies' in protocolManifest));
  for (const adapter of ['@gyblos/payments-upto', '@gyblos/engine-ollama'])
    assert.ok(!(adapter in applicationManifest.dependencies));
  const root = new URL('../packages/core/src/', import.meta.url);
  for (const filename of readdirSync(root, {
    recursive: true,
    encoding: 'utf8',
  }).filter((name) => name.endsWith('.ts'))) {
    const parsed = ts.createSourceFile(
      filename,
      readFileSync(new URL(filename, root), 'utf8'),
      ts.ScriptTarget.Latest,
      true,
    );
    function inspect(node: ts.Node): void {
      if (
        (ts.isImportDeclaration(node) || ts.isExportDeclaration(node)) &&
        node.moduleSpecifier &&
        ts.isStringLiteral(node.moduleSpecifier)
      )
        assert.ok(
          !/^@gyblos\/(?:payments-upto|engine-ollama)(?:\/|$)/.test(
            node.moduleSpecifier.text,
          ),
          `${filename}: ${node.moduleSpecifier.text}`,
        );
      ts.forEachChild(node, inspect);
    }
    inspect(parsed);
  }
});
