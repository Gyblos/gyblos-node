import { createHash } from 'node:crypto';
import { constants, zstdCompressSync, zstdDecompressSync } from 'node:zlib';

import { BATCH_SESSION_DEFAULTS } from '@gyblos/config/batch-session';
import { SESSION_STATES, sessionFail } from '@gyblos/protocol/payment-session';

import type { BatchRecord } from './batch-session-types';
import { BATCH_JOURNAL } from './constants';

function envelope(opening: unknown, packed: string, bytes: number) {
  const { codec } = BATCH_JOURNAL;
  const digest = createHash('sha256')
    .update(codec)
    .update(String(bytes))
    .update(JSON.stringify(opening))
    .update(packed)
    .digest('hex');
  return JSON.stringify({ codec, bytes, opening, packed, digest });
}

export function preparePublication(record: BatchRecord, text: string) {
  if (
    !record.maxInFlight ||
    !record.blocks ||
    !record.opening ||
    record.state !== SESSION_STATES.OPEN
  )
    return text;
  const size = Buffer.byteLength(text);
  if (size < BATCH_JOURNAL.minBytes || size > BATCH_SESSION_DEFAULTS.stateBytes)
    return text;
  const { opening, ...body } = record;
  const packed = zstdCompressSync(JSON.stringify(body), {
    params: {
      [constants.ZSTD_c_compressionLevel]: BATCH_JOURNAL.level,
      [constants.ZSTD_c_windowLog]: BATCH_JOURNAL.windowLog,
      [constants.ZSTD_c_checksumFlag]: 1,
    },
  });
  const compressed = envelope(opening, packed.toString('base64'), size);
  return Buffer.byteLength(compressed) < size ? compressed : text;
}

function object(value: unknown): value is Record<string, unknown> {
  return !!value && typeof value === 'object' && !Array.isArray(value);
}

function unpack(packed: string, maxOutputLength: number) {
  const bytes = Buffer.from(packed, 'base64');
  if (bytes.toString('base64') !== packed) return sessionFail();
  const result = zstdDecompressSync(bytes, {
    rejectGarbageAfterEnd: true,
    maxOutputLength,
    params: { [constants.ZSTD_d_windowLogMax]: BATCH_JOURNAL.windowLog },
  });
  const body: unknown = JSON.parse(result.toString('utf8'));
  if (
    !object(body) ||
    'opening' in body ||
    !body.maxInFlight ||
    !body.blocks ||
    body.state !== SESSION_STATES.OPEN ||
    !Buffer.from(JSON.stringify(body)).equals(result)
  )
    return sessionFail();
  return body;
}

export function readJournal(contents: string): unknown {
  const raw: unknown = JSON.parse(contents);
  if (!object(raw) || !('codec' in raw)) return raw;
  const { codec, opening, packed, bytes } = raw;
  if (
    codec !== BATCH_JOURNAL.codec ||
    typeof packed !== 'string' ||
    typeof bytes !== 'number' ||
    !Number.isSafeInteger(bytes) ||
    bytes <= Buffer.byteLength(contents) ||
    bytes > BATCH_SESSION_DEFAULTS.stateBytes ||
    !object(opening) ||
    envelope(opening, packed, bytes) !== contents
  )
    return sessionFail();
  const record = { ...unpack(packed, bytes), opening };
  if (Buffer.byteLength(JSON.stringify(record)) !== bytes) return sessionFail();
  return record;
}
