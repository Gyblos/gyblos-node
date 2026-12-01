// New synthetic block vectors are independently checked without changing any existing vectors.
import assert from 'node:assert/strict';
import { createHash, webcrypto } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { test } from 'node:test';

import type { BatchExecutionRequest } from '@gyblos/protocol/batch-channel';
import { SESSION_CODES } from '@gyblos/protocol/payment-session';
import {
  decodeSessionBlock,
  encodeSessionBlock,
  sealSessionCheckpoint,
  SESSION_BLOCK_KINDS,
  SESSION_BLOCKS,
  sessionBlockDigest,
  sessionBlockRequestDigest,
} from '@gyblos/protocol/session-blocks';

void test('session block v6 golden bytes and domains match independent OpenSSL and WebCrypto', async () => {
  const fixture: {
    request: BatchExecutionRequest;
    requestDigest: string;
    blockDigest: string;
    vectors: { value: unknown; canonical: string; frameHex: string }[];
  } = JSON.parse(
    await readFile(
      new URL(
        import.meta.resolve('@gyblos/protocol/vectors/session-blocks-v6.json'),
      ),
      'utf8',
    ),
  );
  assert.equal(
    await sessionBlockRequestDigest(fixture.request),
    fixture.requestDigest,
  );
  for (const vector of fixture.vectors) {
    const bytes = Buffer.from(vector.frameHex, 'hex');
    assert.equal(bytes.readUInt32BE(), bytes.length - 4);
    assert.equal(bytes.subarray(4).toString(), vector.canonical);
    assert.deepEqual(Buffer.from(encodeSessionBlock(vector.value)), bytes);
    assert.deepEqual(decodeSessionBlock(bytes), vector.value);
  }
  const first = fixture.vectors[0]!;
  const signing = Buffer.from(SESSION_BLOCKS.digestDomain + first.canonical);
  assert.equal(
    createHash('sha256').update(signing).digest('hex'),
    fixture.blockDigest,
  );
  assert.equal(
    Buffer.from(await webcrypto.subtle.digest('SHA-256', signing)).toString(
      'hex',
    ),
    fixture.blockDigest,
  );
  assert.equal(await sessionBlockDigest(first.value), fixture.blockDigest);
  const sealed = fixture.vectors.find(
    (vector) =>
      (vector.value as { kind: string }).kind === SESSION_BLOCK_KINDS.SEALED,
  )!.value;
  assert.deepEqual(sealed, await sealSessionCheckpoint(first.value));
  for (const { value } of fixture.vectors)
    if ('blockDigest' in (value as object))
      assert.equal(
        (value as { blockDigest: string }).blockDigest,
        fixture.blockDigest,
      );
});

void test('retired session block v5 bytes stay unchanged and are refused by v6', async () => {
  const body = await readFile(
    new URL(
      import.meta.resolve('@gyblos/protocol/vectors/session-blocks-v5.json'),
    ),
  );
  assert.equal(
    createHash('sha256').update(body).digest('hex'),
    'd795852127df5e4cbcc5725ebc13c784d9576896e8943b0ef8c5a227d703ea48',
  );
  const fixture: {
    blockDigest: string;
    vectors: { value: unknown; canonical: string; frameHex: string }[];
  } = JSON.parse(body.toString());
  assert.equal(
    createHash('sha256')
      .update('gyblos/session-block/v5\n' + fixture.vectors[0]!.canonical)
      .digest('hex'),
    fixture.blockDigest,
  );
  for (const vector of fixture.vectors) {
    const bytes = Buffer.from(vector.frameHex, 'hex');
    assert.equal(bytes.subarray(4).toString(), vector.canonical);
    assert.throws(() => decodeSessionBlock(bytes), {
      code: SESSION_CODES.INVALID,
    });
  }
});
