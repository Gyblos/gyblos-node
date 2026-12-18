import assert from 'node:assert/strict';
import { createHash, webcrypto } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { test } from 'node:test';

import { canonicalJson } from '@gyblos/protocol';
import {
  BATCH_METHODS,
  batchChannelDigest,
  parseBatchChannelRequest,
} from '@gyblos/protocol/batch-channel';
import {
  createBatchStreamVerifier,
  decodeBatchStreamEvent,
  encodeBatchStreamEvent,
} from '@gyblos/protocol/batch-stream';

void test('session-v4 reasoning stream vectors match canonical bytes, frames and both SHA-256 implementations', async () => {
  const fixture: {
    request: unknown;
    requestDigest: string;
    vectors: {
      event: { type: string; text?: string };
      canonical: string;
      frameHex: string;
    }[];
  } = JSON.parse(
    await readFile(
      new URL(
        import.meta
          .resolve('@gyblos/protocol/vectors/batch-stream-reasoning-v4.json'),
      ),
      'utf8',
    ),
  );
  const request = parseBatchChannelRequest(fixture.request);
  const signing = Buffer.from(
    'gyblos/session-rpc/v4\n' + canonicalJson(request),
  );
  assert.equal(
    createHash('sha256').update(signing).digest('hex'),
    fixture.requestDigest,
  );
  assert.equal(
    Buffer.from(await webcrypto.subtle.digest('SHA-256', signing)).toString(
      'hex',
    ),
    fixture.requestDigest,
  );
  assert.equal(await batchChannelDigest(request), fixture.requestDigest);
  assert.equal(request.method, BATCH_METHODS.EXECUTE);
  const verifier = await createBatchStreamVerifier(request);
  const streamed: string[] = [];
  const reasoning: string[] = [];
  for (const vector of fixture.vectors) {
    const frame = Buffer.from(vector.frameHex, 'hex');
    assert.equal(frame.readUInt32BE(), frame.length - 4);
    assert.equal(frame.subarray(4).toString(), vector.canonical);
    assert.equal(canonicalJson(vector.event), vector.canonical);
    assert.deepEqual(Buffer.from(encodeBatchStreamEvent(vector.event)), frame);
    assert.deepEqual(decodeBatchStreamEvent(frame), vector.event);
    const accepted = await verifier.accept(vector.event);
    if (accepted.reasoning !== undefined) reasoning.push(accepted.reasoning);
    if (accepted.delta !== undefined) streamed.push(accepted.delta);
    if (accepted.terminal?.result && 'value' in accepted.terminal.result) {
      assert.equal(accepted.terminal.result.value.text, streamed.join(''));
      assert.equal(
        accepted.terminal.result.value.reasoning,
        reasoning.join(''),
      );
    }
  }
  verifier.finish();
  assert.deepEqual(reasoning, ['think']);
  assert.deepEqual(streamed, ['ok', '!']);
});
