import {
  COMMANDS,
  ERRORS,
  LIMITS,
  SSE,
  STATUS,
  WIRE,
  type Command,
} from './constants';
import { parseJson, record } from './contract';

export function uuid(id: unknown): id is string {
  return (
    typeof id === 'string' &&
    /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/.test(
      id,
    )
  );
}
export function frame(raw: unknown) {
  if (typeof raw !== 'string' || raw.length > LIMITS.answer) return undefined;
  const parsed = parseJson(raw);
  if (!record(parsed) || !uuid(parsed.id)) return undefined;
  return {
    ...parsed,
    id: parsed.id,
    command: parsed.command,
    body: parsed.body,
    type: parsed.type,
    data: parsed.data,
    status: parsed.status,
    sse: parsed.sse,
  };
}
export function command(name: unknown): name is Command {
  return Object.values(COMMANDS).some((item) => item === name);
}
export type Reply =
  | { id: string; type: typeof WIRE.HEAD; status: number; sse: boolean }
  | { id: string; type: typeof WIRE.CHUNK; data: string }
  | { id: string; type: typeof WIRE.END | typeof WIRE.FAIL };
export async function dispatchFrame(
  id: string,
  run: () => Promise<Response>,
  send: (reply: Reply) => void,
) {
  let reader: ReadableStreamDefaultReader<Uint8Array> | undefined;
  try {
    const response = await run();
    const sse = response.headers.get('content-type')?.startsWith(SSE) ?? false;
    send({ id, type: WIRE.HEAD, status: response.status, sse });
    reader = response.body?.getReader();
    const decoder = new TextDecoder('utf8', { fatal: true });
    let remaining: number = LIMITS.answer;
    while (reader) {
      const chunk = await reader.read();
      if (chunk.done) break;
      remaining -= chunk.value.byteLength;
      if (remaining < 0) throw Error(ERRORS.TOO_LARGE);
      const data = decoder.decode(chunk.value, { stream: true });
      if (data) send({ id, type: WIRE.CHUNK, data });
    }
    const last = decoder.decode();
    if (last) send({ id, type: WIRE.CHUNK, data: last });
    send({ id, type: WIRE.END });
  } catch {
    await reader?.cancel().catch(() => {});
    send({ id, type: WIRE.FAIL });
  } finally {
    reader?.releaseLock();
  }
}
export function responseCode(code: unknown): code is number {
  return (
    typeof code === 'number' &&
    Number.isSafeInteger(code) &&
    code >= STATUS.OK &&
    code <= STATUS.TIMEOUT &&
    code !== STATUS.EMPTY
  );
}
