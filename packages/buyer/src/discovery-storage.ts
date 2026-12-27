// Serializes private replay metadata updates under a fail-closed cross-process lock.
// Never stores prompts, signed offers, authorization journals or private identity material.
import { randomUUID } from 'node:crypto';
import { constants } from 'node:fs';
import { lstat, mkdir, open, rename, rm } from 'node:fs/promises';
import { dirname, join } from 'node:path';

import { FILE_MODES } from '@gyblos/config';
import { homeLayout, type HomeEnvironment } from '@gyblos/config/home';
import type { KnownSeller } from '@gyblos/core/seller-selection';
import { assertRoleHome } from '@gyblos/node/home';
import { CONTROL_RECORD_VERSION, P2P_ROLES } from '@gyblos/protocol/constants';
import {
  controlArray,
  controlObject,
} from '@gyblos/protocol/control-validation';
import {
  acquireProcessLock,
  type ProcessLock,
} from '@gyblos/runtime/private-file';
import { hasPrivateMode } from '@gyblos/runtime/private-mode';
import {
  ACL_VERDICTS,
  pathsArePrivate,
  type AclTools,
} from '@gyblos/runtime/windows-acl';

import { BUYER_DISCOVERY, BUYER_SELECTION_CODES } from './constants';
import {
  discoveryAdmission,
  matchesDiscovery,
  type DiscoveryAdmission,
} from './discovery-admission';
import { routeHistory } from './discovery-route-history';
import {
  discoveryObservation,
  mergeDiscoveryRow,
  parseDiscoveryRow,
  type DiscoveryRow,
} from './discovery-state';
import { BuyerSelectionError } from './selection-config';

function unavailable(): never {
  throw new BuyerSelectionError(BUYER_SELECTION_CODES.DISCOVERY_STATE);
}
interface DiscoveryAccess {
  platform: NodeJS.Platform;
  acl?: AclTools;
  syncDirectory?: (directory: string) => Promise<void>;
}
const hostAccess: DiscoveryAccess = { platform: process.platform };
async function privateAccess(
  info: { mode: number; uid: number },
  expected: number,
  paths: readonly string[],
  access: DiscoveryAccess,
) {
  if (
    !hasPrivateMode(info, expected, {
      owner: false,
      platform: access.platform,
    })
  )
    unavailable();
  if (
    access.platform === 'win32' &&
    (await pathsArePrivate(paths, access.acl)) !== ACL_VERDICTS.PRIVATE
  )
    unavailable();
}
async function privateDirectory(directory: string, access: DiscoveryAccess) {
  try {
    await mkdir(directory, {
      recursive: true,
      mode: FILE_MODES.privateDirectory,
    });
    const info = await lstat(directory);
    if (!info.isDirectory() || info.isSymbolicLink()) unavailable();
    await privateAccess(info, FILE_MODES.privateDirectory, [directory], access);
  } catch {
    unavailable();
  }
}
async function readRows(path: string, access: DiscoveryAccess) {
  try {
    const file = await open(path, constants.O_RDONLY | constants.O_NOFOLLOW);
    try {
      const info = await file.stat();
      if (!info.isFile() || info.size > BUYER_DISCOVERY.maxStateBytes)
        unavailable();
      await privateAccess(
        info,
        FILE_MODES.privateFile,
        [dirname(path), path],
        access,
      );
      const value: unknown = JSON.parse(await file.readFile('utf8'));
      const input = controlObject(value, [
        'schemaVersion',
        'recordVersion',
        'rows',
      ]);
      if (
        input.schemaVersion !== BUYER_DISCOVERY.schemaVersion ||
        input.recordVersion !== CONTROL_RECORD_VERSION
      )
        unavailable();
      const rows = controlArray(input.rows, BUYER_DISCOVERY.maxStateRows).map(
        parseDiscoveryRow,
      );
      const result = new Map(rows.map((row) => [row.nodeId, row]));
      if (result.size !== rows.length) unavailable();
      return result;
    } finally {
      await file.close();
    }
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT')
      return new Map<string, DiscoveryRow>();
    unavailable();
  }
}
async function readMonotonicRows(
  path: string,
  held: ReadonlyMap<string, DiscoveryRow>,
  access: DiscoveryAccess,
  evicted?: (row: DiscoveryRow) => boolean,
) {
  const next = await readRows(path, access);
  for (const [nodeId, row] of held) {
    const current = next.get(nodeId);
    if (evicted?.(row)) continue;
    if (
      !current ||
      (current.owner !== row.owner &&
        current.catalogSequence <= row.highWater) ||
      current.highWater < row.highWater ||
      current.catalogSequence < row.catalogSequence ||
      current.withdrawnThrough < row.withdrawnThrough ||
      current.conflictedThrough < row.conflictedThrough ||
      (current.catalogSequence === row.catalogSequence &&
        current.catalogDigest !== row.catalogDigest)
    )
      unavailable();
  }
  return next;
}
async function syncDirectory(directory: string) {
  if (process.platform === 'win32') return;
  const parent = await open(directory, 'r');
  try {
    await parent.sync();
  } finally {
    await parent.close();
  }
}
async function writeRows(
  path: string,
  directory: string,
  rows: ReadonlyMap<string, DiscoveryRow>,
  sync: (directory: string) => Promise<void>,
) {
  const bytes = JSON.stringify({
    schemaVersion: BUYER_DISCOVERY.schemaVersion,
    recordVersion: CONTROL_RECORD_VERSION,
    rows: [...rows.values()],
  });
  if (Buffer.byteLength(bytes) > BUYER_DISCOVERY.maxStateBytes) unavailable();
  const temporary = `${path}.${randomUUID()}.tmp`;
  const file = await open(temporary, 'wx', FILE_MODES.privateFile);
  try {
    await file.writeFile(bytes);
    await file.sync();
    await file.close();
    await rename(temporary, path);
    await sync(directory);
  } finally {
    await file.close();
    await rm(temporary, { force: true });
  }
}
function sameDiscoveryRow(left: DiscoveryRow | undefined, right: DiscoveryRow) {
  if (!left) return false;
  const keys = Object.keys(left) as (keyof DiscoveryRow)[];
  return (
    keys.length === Object.keys(right).length &&
    keys.every((key) => left[key] === right[key])
  );
}
// Capacity refusals preserve the observed snapshot without becoming permanent storage failures.
function admittedObservation(
  current: Map<string, DiscoveryRow>,
  incoming: DiscoveryRow,
  allowOwnerChange: boolean | undefined,
  admission: ReturnType<typeof discoveryAdmission>,
) {
  const result = mergeDiscoveryRow(
    current.get(incoming.nodeId),
    incoming,
    allowOwnerChange,
  );
  if (admission && !admission.admit(current, incoming.nodeId)) return undefined;
  if (
    !current.has(incoming.nodeId) &&
    current.size >= BUYER_DISCOVERY.maxStateRows
  )
    unavailable();
  return result;
}

function mergeObservations(
  current: Map<string, DiscoveryRow>,
  incoming: readonly DiscoveryRow[],
  allowOwnerChange: boolean | undefined,
  admission: ReturnType<typeof discoveryAdmission>,
) {
  const accepted: boolean[] = [];
  let changed = false;
  for (const row of incoming) {
    const result = admittedObservation(
      current,
      row,
      allowOwnerChange,
      admission,
    );
    if (!result) {
      accepted.push(false);
      continue;
    }
    const heldRow = current.get(row.nodeId);
    if (!sameDiscoveryRow(heldRow, result.row)) {
      current.set(row.nodeId, result.row);
      changed = true;
    }
    accepted.push(result.accepted);
  }
  return { accepted, changed };
}

interface DiscoverySession {
  directory: string;
  path: string;
  lock: string;
  access: DiscoveryAccess;
  admission: ReturnType<typeof discoveryAdmission>;
  rows: Map<string, DiscoveryRow>;
  previous: Promise<void>;
  failed: boolean;
}
function latestRows(session: DiscoverySession) {
  const { path, rows, access, admission } = session;
  return readMonotonicRows(path, rows, access, admission?.evictable);
}
async function observeDiscoveryRows(
  session: DiscoverySession,
  sellers: readonly KnownSeller[],
  options: { allowOwnerChange?: boolean },
  history: Pick<ReturnType<typeof routeHistory>, 'advance' | 'indexed'>,
  direct = false,
) {
  const incoming = await Promise.all(
    sellers.map((seller) => discoveryObservation(seller)),
  );
  const pending = session.previous;
  let release = () => {};
  session.previous = new Promise<void>((resolve) => {
    release = resolve;
  });
  await pending;
  let lock: ProcessLock | undefined;
  try {
    if (session.failed) unavailable();
    await privateDirectory(session.directory, session.access);
    lock = await acquireProcessLock(session.lock);
    const current = await latestRows(session);
    const foreign =
      current.size !== session.rows.size ||
      [...current].some(
        ([nodeId, row]) => !sameDiscoveryRow(session.rows.get(nodeId), row),
      );
    const previous = direct ? current.get(incoming[0]!.nodeId) : undefined;
    const { accepted, changed } = mergeObservations(
      current,
      incoming,
      options.allowOwnerChange,
      session.admission,
    );
    if (changed)
      await writeRows(
        session.path,
        session.directory,
        current,
        session.access.syncDirectory ?? syncDirectory,
      );
    else if (foreign)
      await (session.access.syncDirectory ?? syncDirectory)(session.directory);
    session.rows = current;
    if (!direct)
      await history.indexed(incoming.filter((_, index) => accepted[index]));
    else if (accepted[0] && changed)
      await history.advance(previous, current.get(incoming[0]!.nodeId)!);
    return accepted;
  } catch {
    session.failed = true;
    return unavailable();
  } finally {
    try {
      await lock?.release();
    } catch {
      session.failed = true;
      unavailable();
    } finally {
      release();
    }
  }
}

export async function buyerDiscoveryState(
  environment: HomeEnvironment,
  policy?: DiscoveryAdmission,
  access = hostAccess,
) {
  await assertRoleHome(P2P_ROLES.BUYER, environment);
  const { directory, path, lock } = await discoveryPaths(environment, access);
  const rows = await readRows(path, access);
  if ((await lstat(path).catch(() => undefined))?.isFile()) {
    try {
      await (access.syncDirectory ?? syncDirectory)(directory);
    } catch {
      unavailable();
    }
  }
  const session: DiscoverySession = {
    directory,
    path,
    lock,
    access,
    admission: discoveryAdmission(policy),
    rows,
    previous: Promise.resolve(),
    failed: false,
  };
  const admits = async (owner: string, nodeId: string, now: number) => {
    if (session.failed) unavailable();
    await privateDirectory(directory, access);
    session.rows = await latestRows(session);
    return matchesDiscovery(session.rows, { owner, nodeId }, now);
  };
  const history = routeHistory(
    () => session.rows,
    join(directory, BUYER_DISCOVERY.routeFile),
  );
  return {
    currentRoute: history.currentRoute,
    knownIroh: history.knownIroh,
    eligible(
      identities: readonly { owner: string; nodeId: string }[],
      now: number,
    ) {
      if (session.failed) unavailable();
      return identities.filter((identity) =>
        matchesDiscovery(session.rows, identity, now),
      );
    },
    admits,
    async permits(owner: string, nodeId: string, digest: string, now: number) {
      return (
        (await admits(owner, nodeId, now)) &&
        session.rows.get(nodeId)?.catalogDigest === digest
      );
    },
    async observe(
      seller: KnownSeller,
      options: { allowOwnerChange?: boolean } = {},
    ) {
      return (
        await observeDiscoveryRows(session, [seller], options, history, true)
      )[0]!;
    },
    async observeMany(
      sellers: readonly KnownSeller[],
      options: { allowOwnerChange?: boolean } = {},
    ) {
      await observeDiscoveryRows(session, sellers, options, history);
    },
  };
}
export type BuyerDiscoveryState = Awaited<
  ReturnType<typeof buyerDiscoveryState>
>;

async function discoveryPaths(
  environment: HomeEnvironment,
  access: DiscoveryAccess,
) {
  const directory = homeLayout(environment).roles.buyer;
  await privateDirectory(directory, access);
  return {
    directory,
    path: join(directory, BUYER_DISCOVERY.stateFile),
    lock: join(directory, BUYER_DISCOVERY.lockFile),
  };
}
