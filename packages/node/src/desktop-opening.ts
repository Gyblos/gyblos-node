import { BATCH_SESSION_DEFAULTS } from '@gyblos/config/batch-session';
import { desktopOpeningPaths } from '@gyblos/config/home-desktop';
import {
  controlAddress,
  controlAtomic,
  controlFail,
  controlHex,
  controlInteger,
  controlObject,
} from '@gyblos/protocol/control-validation';
import {
  PAYMENT_SESSION,
  SESSION_CODES,
  sessionFail,
} from '@gyblos/protocol/payment-session';
import {
  acquireProcessLock,
  ensurePrivatePaymentPaths,
  readPrivateFile,
  writePrivateFile,
} from '@gyblos/runtime/private-file';

export const OPENING_STATES = {
  ARMED: 'armed',
  OPENING: 'opening',
  USED: 'used',
  RETIRED: 'retired',
} as const;
export type OpeningState = (typeof OPENING_STATES)[keyof typeof OPENING_STATES];
const MAX_BYTES = 1024;
export interface OpeningGrant {
  previousChannelId: string;
  sellerNodeId: string;
  owner: string;
  depositAtomic: string;
  lifetimeMs: number;
  perResponseMax: string;
  questionDigest: string;
}
export interface DesktopRequestBinding {
  channelId: string;
  sellerNodeId: string;
  requestId: string;
  baseAtomic: string;
  previousChannelId?: string;
}
export interface OpeningGrantView {
  id: string;
  state: OpeningState;
  grant?: OpeningGrant;
  channelId?: string;
  previousChannelId?: string;
}
interface OpeningRecord {
  state: OpeningState;
  id: string;
  payload?: string;
  used?: string;
}
function grant(value: unknown): OpeningGrant {
  const row = controlObject(value, [
    'previousChannelId',
    'sellerNodeId',
    'owner',
    'depositAtomic',
    'lifetimeMs',
    'perResponseMax',
    'questionDigest',
  ]);
  const depositAtomic = controlAtomic(row.depositAtomic);
  const perResponseMax = controlAtomic(row.perResponseMax);
  if (depositAtomic === '0' || perResponseMax === '0') controlFail();
  return {
    previousChannelId: controlAddress(row.previousChannelId),
    sellerNodeId: controlHex(row.sellerNodeId),
    owner: controlAddress(row.owner),
    depositAtomic,
    lifetimeMs: controlInteger(
      row.lifetimeMs,
      BATCH_SESSION_DEFAULTS.minLifetimeMs,
      BATCH_SESSION_DEFAULTS.maxLifetimeMs,
    ),
    perResponseMax,
    questionDigest: controlHex(row.questionDigest),
  };
}
function binding(value: unknown): DesktopRequestBinding {
  const hasPrevious =
    !!value &&
    typeof value === 'object' &&
    Object.hasOwn(value, 'previousChannelId');
  const row = controlObject(value, [
    'channelId',
    'sellerNodeId',
    'requestId',
    'baseAtomic',
    ...(hasPrevious ? ['previousChannelId'] : []),
  ]);
  return {
    channelId: controlAddress(row.channelId),
    sellerNodeId: controlHex(row.sellerNodeId),
    requestId: controlHex(row.requestId, PAYMENT_SESSION.requestIdBytes),
    baseAtomic: controlAtomic(row.baseAtomic),
    ...(hasPrevious && {
      previousChannelId: controlAddress(row.previousChannelId),
    }),
  };
}
export const isOpeningIntent = (id: unknown): id is string =>
  typeof id === 'string' &&
  /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/.test(
    id,
  );

export function grantMatchesRequest(
  grantRecord: OpeningGrant,
  request: {
    previousChannelId?: string;
    sellerNodeId: string;
    owner: string;
    maxAtomic: string;
    questionDigest?: string;
  },
) {
  return (
    (request.previousChannelId === undefined ||
      grantRecord.previousChannelId === request.previousChannelId) &&
    grantRecord.sellerNodeId === request.sellerNodeId &&
    grantRecord.owner === request.owner &&
    BigInt(grantRecord.perResponseMax) >= BigInt(request.maxAtomic) &&
    (request.questionDigest === undefined ||
      grantRecord.questionDigest === request.questionDigest)
  );
}

interface OpeningIo {
  read(): Promise<OpeningRecord | undefined>;
  write(record: OpeningRecord): Promise<void>;
  grantOf(payload: string | undefined): OpeningGrant | undefined;
  bindingOf(payload: string | undefined): DesktopRequestBinding | undefined;
  view(record: OpeningRecord): OpeningGrantView;
}
function openingIo(paths: ReturnType<typeof desktopOpeningPaths>): OpeningIo {
  const grantOf = (payload: string | undefined) => {
    try {
      return payload ? grant(JSON.parse(payload)) : undefined;
    } catch {
      return undefined;
    }
  };
  const bindingOf = (payload: string | undefined) => {
    try {
      return payload ? binding(JSON.parse(payload)) : undefined;
    } catch {
      return undefined;
    }
  };
  return {
    async read() {
      const text = await readPrivateFile(paths.state, MAX_BYTES);
      if (!text) return undefined;
      const lines = text.split('\n');
      const head = lines[0]!;
      const payload = lines.length > 1 && lines[1] ? lines[1] : undefined;
      const used = lines.length > 2 && lines[2] ? lines[2] : undefined;
      for (const state of Object.values(OPENING_STATES)) {
        if (head.startsWith(state)) {
          const id = head.slice(state.length);
          if (isOpeningIntent(id)) return { state, id, payload, used };
        }
      }
      return undefined;
    },
    write(record) {
      return writePrivateFile(
        paths.state,
        [
          record.state + record.id,
          record.payload ?? '',
          ...(record.used ? [record.used] : []),
        ].join('\n'),
        MAX_BYTES,
      );
    },
    grantOf,
    bindingOf,
    view(record) {
      const usedBinding = bindingOf(record.used);
      const grantRecord =
        record.state === OPENING_STATES.USED
          ? undefined
          : grantOf(record.payload);
      return {
        id: record.id,
        state: record.state,
        ...(grantRecord && { grant: grantRecord }),
        ...(usedBinding && {
          channelId: usedBinding.channelId,
          ...(usedBinding.previousChannelId && {
            previousChannelId: usedBinding.previousChannelId,
          }),
        }),
      };
    },
  };
}
async function withLock<T>(
  io: OpeningIo,
  paths: ReturnType<typeof desktopOpeningPaths>,
  id: string,
  run: (current: OpeningRecord | undefined) => Promise<T>,
): Promise<T> {
  if (!isOpeningIntent(id)) return sessionFail(SESSION_CODES.INVALID);
  await ensurePrivatePaymentPaths(paths);
  const lock = await acquireProcessLock(paths.lock);
  try {
    return await run(await io.read());
  } finally {
    await lock.release();
  }
}
async function transition(
  io: OpeningIo,
  paths: ReturnType<typeof desktopOpeningPaths>,
  id: string,
  next: OpeningState,
  from: readonly OpeningState[],
  payload?: string,
) {
  return withLock(io, paths, id, async (current) => {
    if (
      next === OPENING_STATES.RETIRED &&
      current?.state === next &&
      current.id === id
    )
      return true;
    if (!current || current.id !== id || !from.includes(current.state))
      return false;
    await io.write({
      state: next,
      id,
      payload,
      ...(current.used && { used: current.used }),
    });
    return true;
  });
}
async function stateIs(
  io: OpeningIo,
  id: string,
  state: OpeningState,
): Promise<boolean> {
  if (!isOpeningIntent(id)) return false;
  const current = await io.read();
  return current?.state === state && current.id === id;
}
async function whileArmedOp<T>(
  io: OpeningIo,
  paths: ReturnType<typeof desktopOpeningPaths>,
  id: string,
  operation: () => Promise<T>,
): Promise<T> {
  if (!isOpeningIntent(id)) return sessionFail(SESSION_CODES.UNVERIFIED);
  await ensurePrivatePaymentPaths(paths);
  const lock = await acquireProcessLock(paths.lock);
  try {
    const current = await io.read();
    if (current?.state !== OPENING_STATES.ARMED || current.id !== id)
      return sessionFail(SESSION_CODES.UNVERIFIED);
    return await operation();
  } finally {
    await lock.release();
  }
}
async function beginOp(
  io: OpeningIo,
  paths: ReturnType<typeof desktopOpeningPaths>,
  id: string,
): Promise<boolean> {
  try {
    return await withLock(io, paths, id, async (current) => {
      if (!current || current.id !== id) return false;
      if (current.state === OPENING_STATES.OPENING) return true;
      if (current.state !== OPENING_STATES.ARMED) return false;
      await io.write({
        state: OPENING_STATES.OPENING,
        id,
        payload: current.payload,
        ...(current.used && { used: current.used }),
      });
      return true;
    });
  } catch (error) {
    if (error instanceof Error && 'code' in error) return false;
    throw error;
  }
}
async function armOp(
  io: OpeningIo,
  paths: ReturnType<typeof desktopOpeningPaths>,
  id: string,
  grantRecord?: OpeningGrant,
) {
  return withLock(io, paths, id, async (current) => {
    await io.write({
      state: OPENING_STATES.ARMED,
      id,
      payload: grantRecord ? JSON.stringify(grant(grantRecord)) : undefined,
      ...(current?.used && { used: current.used }),
    });
    return true;
  });
}
async function consumeOp(
  io: OpeningIo,
  paths: ReturnType<typeof desktopOpeningPaths>,
  id: string,
  ref?: DesktopRequestBinding,
) {
  return withLock(io, paths, id, async (current) => {
    if (
      !current ||
      current.id !== id ||
      (current.state !== OPENING_STATES.ARMED &&
        current.state !== OPENING_STATES.OPENING)
    )
      return sessionFail(SESSION_CODES.UNVERIFIED);
    const payload = ref ? JSON.stringify(binding(ref)) : undefined;
    await io.write({
      state: OPENING_STATES.USED,
      id,
      payload,
      ...(payload
        ? { used: payload }
        : current.used
          ? { used: current.used }
          : {}),
    });
    return true;
  });
}
async function referenceOp(io: OpeningIo, id: string) {
  if (!isOpeningIntent(id)) return undefined;
  const current = await io.read();
  if (current?.state !== OPENING_STATES.USED || current.id !== id)
    return undefined;
  return io.bindingOf(current.payload);
}
async function grantOp(io: OpeningIo, id: string) {
  if (!isOpeningIntent(id)) return undefined;
  const current = await io.read();
  if (
    !current ||
    current.id !== id ||
    (current.state !== OPENING_STATES.ARMED &&
      current.state !== OPENING_STATES.OPENING)
  )
    return undefined;
  return io.grantOf(current.payload);
}
async function inspectOp(io: OpeningIo) {
  const current = await io.read();
  return current ? io.view(current) : undefined;
}
async function viewOp(io: OpeningIo, id: string) {
  if (!isOpeningIntent(id)) return undefined;
  const current = await io.read();
  return current?.id === id ? io.view(current) : undefined;
}
export function desktopOpening(
  environment: Parameters<typeof desktopOpeningPaths>[0],
) {
  const paths = desktopOpeningPaths(environment);
  const io = openingIo(paths);
  return {
    whileArmed: <T>(id: string, operation: () => Promise<T>) =>
      whileArmedOp(io, paths, id, operation),
    armed: (id: string) => stateIs(io, id, OPENING_STATES.ARMED),
    opening: (id: string) => stateIs(io, id, OPENING_STATES.OPENING),
    begin: (id: string) => beginOp(io, paths, id),
    arm: (id: string, grantRecord?: OpeningGrant) =>
      armOp(io, paths, id, grantRecord),
    declined: (id: string) =>
      transition(io, paths, id, OPENING_STATES.RETIRED, [
        OPENING_STATES.USED,
        OPENING_STATES.OPENING,
      ]),
    retire: (id: string) =>
      transition(io, paths, id, OPENING_STATES.RETIRED, [
        OPENING_STATES.ARMED,
        OPENING_STATES.OPENING,
      ]),
    reference: (id: string) => referenceOp(io, id),
    grant: (id: string) => grantOp(io, id),
    inspect: () => inspectOp(io),
    view: (id: string) => viewOp(io, id),
    consume: (id: string, ref?: DesktopRequestBinding) =>
      consumeOp(io, paths, id, ref),
  };
}
