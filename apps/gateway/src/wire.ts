import { BUYER_ACCOUNT_ID } from '@gyblos/protocol/buyer-auth';

import {
  BUS,
  COMMANDS,
  ERRORS,
  LIMITS,
  MANAGED_ACCOUNT_PREFIX,
  MANAGED_POLICY,
  MANAGED_TRANSPORT,
  SSE,
  STATUS,
  WIRE,
  type Command,
} from './constants';
import { parseJson, record, sharedBuyer } from './contract';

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
  maskScope?: string;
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
  if (type === WIRE.REQUEST && command(task) && record(body)) {
    const { maskScope } = parsed;
    if (size === BUS.fields.request) return { id, type, command: task, body };
    if (
      size === BUS.fields.request + 1 &&
      task === COMMANDS.CHAT &&
      typeof maskScope === 'string' &&
      /^[a-f0-9]{64}$/.test(maskScope)
    )
      return { id, type, command: task, body, maskScope };
  }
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
const nativePrefix = MANAGED_TRANSPORT.NATIVE + ':';
const receiptFields = ['seller', 'requestId', 'model', 'prices', 'maxAtomic'];
function nativeWidth(value: number) {
  return (
    Number.isSafeInteger(value) &&
    value >= 1 &&
    value <= MANAGED_POLICY.maxNativeParallel
  );
}

export function nativeCapacity(value: string | undefined) {
  if (value === undefined) return 1;
  const limit = Number(value);
  if (!nativeWidth(limit) || String(limit) !== value)
    throw Error(ERRORS.CONFIG);
  return limit;
}

export function capacityHeader(limit: number, merchant: boolean) {
  if (merchant) return String(limit);
  return limit === 1 ? null : nativePrefix + limit;
}

export function pairedPolicy(account: string, header: unknown) {
  if (header === null) return bridgePolicy(account);
  if (typeof header !== 'string') return;
  const policy = header.startsWith(nativePrefix)
    ? bridgePolicy(
        account,
        undefined,
        Number(header.slice(nativePrefix.length)),
      )
    : bridgePolicy(account, Number(header));
  return policy?.header === header ? policy : undefined;
}

export function bridgePolicy(
  account: string,
  capacity?: number,
  native?: number,
) {
  const shared = sharedBuyer(account);
  const seller = account.startsWith(MANAGED_ACCOUNT_PREFIX)
    ? account.slice(MANAGED_ACCOUNT_PREFIX.length)
    : undefined;
  if (seller === undefined) {
    if (
      native !== undefined ||
      capacity !== undefined ||
      (!shared && !BUYER_ACCOUNT_ID.test(account))
    )
      return;
  } else if (!/^[a-f0-9]{64}$/.test(seller)) return;
  if (
    capacity !== undefined &&
    (!Number.isSafeInteger(capacity) ||
      capacity < 1 ||
      capacity > MANAGED_POLICY.maxParallel)
  )
    return;
  if (native !== undefined && (capacity !== undefined || !nativeWidth(native)))
    return;
  const merchant = capacity !== undefined;
  const limit = capacity ?? native ?? (seller || shared ? 1 : BUS.maxActive);
  return {
    seller,
    shared,
    merchant,
    limit,
    header: seller ? capacityHeader(limit, merchant) : null,
  };
}
export function allowedRequest(
  policy: NonNullable<ReturnType<typeof bridgePolicy>>,
  item: RequestFrame,
) {
  const { body, command: task } = item;
  if (policy.shared) return task === COMMANDS.MODELS || task === COMMANDS.CHAT;
  if (!policy.seller) return task !== COMMANDS.RECEIPT;
  if (body.seller !== policy.seller || !uuid(body.requestId)) return false;
  if (task === COMMANDS.CHAT) return true;
  if (task !== COMMANDS.RECEIPT) return false;
  const size = Object.keys(body).length;
  return policy.merchant
    ? size === 2
    : size === receiptFields.length &&
        receiptFields.every((field) => Object.hasOwn(body, field));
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
