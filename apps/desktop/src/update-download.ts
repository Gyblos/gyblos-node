import { createHash } from 'node:crypto';
import { createWriteStream } from 'node:fs';
import { rm } from 'node:fs/promises';
import { join } from 'node:path';
import { Readable, Transform } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import type { ReadableStream as WebReadableStream } from 'node:stream/web';

import { DESKTOP_UPDATE } from './constants';
import {
  DesktopUpdateError,
  type DesktopArchive,
  type DesktopUpdateFailure,
} from './update-check';

interface DesktopDownloadInput {
  version: string;
  archive: DesktopArchive;
  dir: string;
  request: typeof fetch;
  signal: AbortSignal;
  progress(percent: number): void;
}

const hosts: readonly string[] = DESKTOP_UPDATE.ASSET_HOSTS;
const redirects: readonly number[] = DESKTOP_UPDATE.REDIRECT_STATUS;
const checksumLine = /^([0-9a-f]{64})\s+\*?(\S+)\s*$/;

function trusted(href: URL) {
  return href.protocol === 'https:' && hosts.includes(href.hostname);
}

function fail(reason: DesktopUpdateFailure): never {
  throw new DesktopUpdateError(reason);
}

async function open(
  request: typeof fetch,
  start: string,
  signal: AbortSignal,
): Promise<Response> {
  let href = start;
  for (let hop = 0; hop <= DESKTOP_UPDATE.MAX_REDIRECTS; hop++) {
    if (!trusted(new URL(href))) fail(DESKTOP_UPDATE.FAILURE.DOWNLOAD);
    const response = await request(href, {
      method: 'GET',
      redirect: 'manual',
      signal,
    });
    if (redirects.includes(response.status)) {
      const location = response.headers.get('location');
      await response.body?.cancel().catch(() => {});
      if (!location) fail(DESKTOP_UPDATE.FAILURE.DOWNLOAD);
      href = new URL(location, href).href;
      continue;
    }
    if (!response.ok || !response.body) fail(DESKTOP_UPDATE.FAILURE.DOWNLOAD);
    return response;
  }
  return fail(DESKTOP_UPDATE.FAILURE.DOWNLOAD);
}

async function checksum(response: Response, limit: number) {
  const reader = response.body!.getReader();
  const chunks: Uint8Array[] = [];
  let size = 0;
  try {
    for (;;) {
      const part = await reader.read();
      if (part.done) break;
      size += part.value.byteLength;
      if (size > limit) fail(DESKTOP_UPDATE.FAILURE.VERIFY);
      chunks.push(part.value);
    }
  } catch (error) {
    await reader.cancel().catch(() => {});
    throw error;
  } finally {
    reader.releaseLock();
  }
  return Buffer.concat(chunks).toString('utf8');
}

export async function downloadDesktopUpdate(
  input: DesktopDownloadInput,
): Promise<string> {
  const { archive } = input;
  const signal = AbortSignal.any([
    input.signal,
    AbortSignal.timeout(DESKTOP_UPDATE.DOWNLOAD_TIMEOUT_MS),
  ]);
  const sumResponse = await open(input.request, archive.checksumUrl, signal);
  const text = await checksum(sumResponse, DESKTOP_UPDATE.CHECKSUM_MAX_BYTES);
  const match = checksumLine.exec(text.trim());
  if (!match || match[2] !== archive.name) fail(DESKTOP_UPDATE.FAILURE.VERIFY);
  const expected = match[1]!;

  const response = await open(input.request, archive.url, signal);
  const path = join(input.dir, archive.name);
  const hash = createHash('sha256');
  let received = 0;
  const meter = new Transform({
    transform(chunk: Buffer, _encoding, done) {
      received += chunk.length;
      if (received > archive.size)
        return done(new DesktopUpdateError(DESKTOP_UPDATE.FAILURE.DOWNLOAD));
      hash.update(chunk);
      input.progress(
        Math.min(
          DESKTOP_UPDATE.PROGRESS.BEFORE_DONE,
          Math.floor((received * DESKTOP_UPDATE.PROGRESS.SCALE) / archive.size),
        ),
      );
      done(null, chunk);
    },
  });
  try {
    await pipeline(
      Readable.fromWeb(response.body as WebReadableStream),
      meter,
      createWriteStream(path, { flags: 'wx', mode: 0o600 }),
    );
  } catch {
    await rm(path, { force: true });
    fail(DESKTOP_UPDATE.FAILURE.DOWNLOAD);
  }
  if (received !== archive.size) {
    await rm(path, { force: true });
    fail(DESKTOP_UPDATE.FAILURE.DOWNLOAD);
  }
  if (hash.digest('hex') !== expected) {
    await rm(path, { force: true });
    fail(DESKTOP_UPDATE.FAILURE.VERIFY);
  }
  return path;
}
