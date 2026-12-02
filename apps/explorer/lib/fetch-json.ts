import { FETCH } from './constants';
import { SourceShapeError } from './validate';

export async function fetchJson(
  url: string,
  where: string,
  maxBytes: number = FETCH.maxResponseBytes,
): Promise<unknown> {
  const response = await fetch(url, {
    headers: { accept: 'application/json' },
    signal: AbortSignal.timeout(FETCH.timeoutMs),
  });
  if (!response.ok || !response.body) {
    void response.body?.cancel().catch(() => {});
    throw new SourceShapeError(where);
  }
  const reader = response.body.getReader();
  const decoder = new TextDecoder('utf-8', { fatal: true });
  let size = 0;
  const chunks: string[] = [];
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      size += value.byteLength;
      if (size > maxBytes) throw new SourceShapeError(`${where} size`);
      chunks.push(decoder.decode(value, { stream: true }));
    }
    return JSON.parse(chunks.join('') + decoder.decode()) as unknown;
  } catch (error) {
    void reader.cancel().catch(() => {});
    throw error;
  } finally {
    reader.releaseLock();
  }
}
