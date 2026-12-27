import { BUYER_ACCOUNT_ID } from '@gyblos/protocol/buyer-auth';

import {
  BUS,
  COMMANDS,
  ERRORS,
  LIMITS,
  MANAGED_ACCOUNT_PREFIX,
  MANAGED_POLICY,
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
interface RequestFrame {
  id: string;
  type: typeof WIRE.REQUEST;
  command: Command;
  body: Record<string, unknown>;
}
type Frame = RequestFrame | Reply | { id: string; type: typeof WIRE.CANCEL };
function command(name: unknown): name is Command {
  return Object.values(COMMANDS).some((item) => item === name);
}
export function frame(raw: unknown): Frame | undefined {
  if (typeof raw !== 'string' || raw.length > LIMITS.answer) return;
  const parsed = parseJson(raw);
  if (!record(parsed) || !uuid(parsed.id)) return;
  const { id, type, command: task, body, status, sse, data } = parsed;
  const size = Object.keys(parsed).length;
  if (
    type === WIRE.REQUEST &&
    size === BUS.fields.request &&
    command(task) &&
    record(body)
  )
    return { id, type, command: task, body };
  if (
    type === WIRE.HEAD &&
    size === BUS.fields.head &&
    responseCode(status) &&
    typeof sse === 'boolean'
  )
    return { id, type, status, sse };
  if (
    type === WIRE.CHUNK &&
    size === BUS.fields.chunk &&
    typeof data === 'string'
  )
    return { id, type, data };
  if (
    size === BUS.fields.control &&
    (type === WIRE.CANCEL || type === WIRE.END || type === WIRE.FAIL)
  )
    return { id, type };
}
export function bridgePolicy(account: string, capacity?: number) {
  const seller = account.startsWith(MANAGED_ACCOUNT_PREFIX)
    ? account.slice(MANAGED_ACCOUNT_PREFIX.length)
    : undefined;
  if (seller === undefined) {
    if (capacity !== undefined || !BUYER_ACCOUNT_ID.test(account)) return;
  } else if (!/^[a-f0-9]{64}$/.test(seller)) return;
  if (
    capacity !== undefined &&
    (!Number.isSafeInteger(capacity) ||
      capacity < 1 ||
      capacity > MANAGED_POLICY.maxParallel)
  )
    return;
  return {
    seller,
    merchant: capacity !== undefined,
    limit: capacity ?? (seller ? 1 : BUS.maxActive),
  };
}
export function allowedRequest(
  policy: NonNullable<ReturnType<typeof bridgePolicy>>,
  item: RequestFrame,
) {
  const { body, command: task } = item;
  if (!policy.seller) return task !== COMMANDS.RECEIPT;
  if (body.seller !== policy.seller || !uuid(body.requestId)) return false;
  return (
    task === COMMANDS.CHAT ||
    (policy.merchant &&
      task === COMMANDS.RECEIPT &&
      Object.keys(body).length === 2)
  );
}
export type Reply =
  | { id: string; type: typeof WIRE.HEAD; status: number; sse: boolean }
  | { id: string; type: typeof WIRE.CHUNK; data: string }
  | { id: string; type: typeof WIRE.END | typeof WIRE.FAIL };
export async function dispatchFrame(
  id: string,
  run: () => Promise<Response>,
  send: (reply: Reply) => void,
  managed = false,
) {
  let reader: ReadableStreamDefaultReader<Uint8Array> | undefined;
  try {
    const response = await run();
    const sse = response.headers.get('content-type')?.startsWith(SSE) ?? false;
    send({ id, type: WIRE.HEAD, status: response.status, sse });
    reader = response.body?.getReader();
    const decoder = new TextDecoder('utf8', { fatal: true });
    let remaining: number = managed ? BUS.approvedBytes : LIMITS.answer;
    while (reader) {
      const chunk = await reader.read();
      if (chunk.done) break;
      remaining -= chunk.value.byteLength;
      if (remaining < 0) throw Error(ERRORS.TOO_LARGE);
      for (
        let start = 0;
        start < chunk.value.byteLength;
        start += BUS.chunkBytes
      ) {
        const piece = chunk.value.subarray(start, start + BUS.chunkBytes);
        const data = decoder.decode(piece, { stream: true });
        if (data) send({ id, type: WIRE.CHUNK, data });
      }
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
