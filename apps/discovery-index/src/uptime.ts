// Owns public seller uptime: which five-minute slots each NodeId held a signed presence the index
// accepted, and GET /v1/uptime?node=<NodeId>, which reports the share of slots seen over the last day,
// week and month. A window starts no earlier than the NodeId was first seen, so a new seller is not
// counted down for time before it existed. Its sightings also feed GET /v1/network (network.ts). Built
// only from records the index already verified.
import {
  DISCOVERY_INDEX_LIMITS,
  INDEX_ERRORS,
  NETWORK_HISTORY,
  UPTIME,
} from './constants';
import { indexFail } from './errors';

export { UPTIME } from './constants';

// The longest reported window; reads never go further back than this.
const REPORT_DAYS = UPTIME.windowDays.at(-1)!;

export interface UptimeRow {
  hour: number;
  // One bit per five-minute slot of the hour, lowest bit first.
  slots: number;
  firstAt: number;
  lastAt: number;
}

// A NodeId the index has seen: its first sighting ever and its latest since a given hour (null if none).
export interface Sighting {
  nodeId: string;
  firstAt: number;
  lastAt: number | null;
}

export interface UptimeStorage extends NetworkHistoryStorage {
  // Marks the slot holding `now` for the NodeId.
  markSeen(nodeId: string, now: number, maxNodes?: number): Promise<void>;
  // The NodeId's rows from `sinceHour` on, oldest first.
  seen(nodeId: string, sinceHour: number): Promise<UptimeRow[]>;
  // When the NodeId was first seen, kept after its rows are pruned; null when never seen.
  firstSeen(nodeId: string): Promise<number | null>;
  // Every NodeId ever seen, at most `limit`, with its latest sighting from `sinceHour` on.
  sightings(sinceHour: number, limit: number): Promise<Sighting[]>;
  // Drops rows older than the retention period (UPTIME.retentionDays).
  pruneUptime(now: number): Promise<void>;
}

export interface NetworkHistoryStorage {
  markAlive(now: number): Promise<void>;
  aliveSlots(sinceHour: number, untilHour: number): Promise<AliveRow[]>;
  onlineSlots(sinceHour: number, untilHour: number): Promise<OnlineRow[]>;
  networkDays(firstDay: number): Promise<NetworkDayRow[]>;
  saveNetworkDay(row: NetworkDayRow): Promise<void>;
  networkHours(sinceHour: number, untilHour: number): Promise<NetworkHourRow[]>;
  saveNetworkHours(rows: readonly NetworkHourRow[]): Promise<void>;
}

export interface NetworkDayRow {
  day: number;
  nodeSlots: number;
  peak: number;
  coveredSlots: number;
}

export interface NetworkHourRow {
  hour: number;
  nodeSlots: number;
  peak: number;
  coveredSlots: number;
}

export interface AliveRow {
  hour: number;
  slots: number;
}

export interface OnlineRow {
  hour: number;
  counts: number[];
}

export const slotOf = (now: number) => Math.floor(now / UPTIME.slotMs);
export const hourOf = (now: number) => Math.floor(now / UPTIME.hourMs);
export const slotBit = (now: number) =>
  1 << (slotOf(now) % UPTIME.slotsPerHour);
export const dayOfHour = (hour: number) =>
  Math.floor(hour / NETWORK_HISTORY.hoursPerDay);
export const slotBits = (slots: number) =>
  Array.from({ length: UPTIME.slotsPerHour }, (_, bit) => (slots >> bit) & 1);
export const vouchedSlots = (now: number) =>
  Array.from(
    { length: NETWORK_HISTORY.heartbeatSlots },
    (_, back) => now - back * UPTIME.slotMs,
  );
// The first hour kept: rows before it are pruned.
export const retainedHour = (now: number) =>
  hourOf(now - UPTIME.retentionDays * UPTIME.dayMs);
// The first hour a report reads.
export const reportedHour = (now: number) =>
  hourOf(now - REPORT_DAYS * UPTIME.dayMs);

// One write per NodeId and slot per app instance: sellers refresh their presence far more often
// than every five minutes, and the storage write is idempotent anyway. Old rows are pruned here, on
// its own throttle and separately from record pruning, so retention holds even when no new NodeId
// publishes and a failing uptime table never blocks admitting one.
export function uptimeRecorder(
  storage: UptimeStorage | undefined,
  maxNodes: number = DISCOVERY_INDEX_LIMITS.maxNodes,
) {
  // High-water admission bounds distinct nodes in one five-minute slot. Rotate only between
  // slots, instead of evicting current entries when a smaller process cache fills.
  const written = new Set<string>();
  let writtenSlot: number | undefined;
  let prunedAt = -Infinity;
  return async (nodeId: string, now: number) => {
    if (!storage) return;
    const slot = slotOf(now);
    if (writtenSlot === undefined || slot > writtenSlot) {
      writtenSlot = slot;
      written.clear();
    }
    if (slot === writtenSlot && written.has(nodeId)) return;
    // Reserve before any await, including pruning. Concurrent accepted presences share this write.
    if (slot === writtenSlot) written.add(nodeId);
    try {
      if (now - prunedAt >= UPTIME.pruneIntervalMs) {
        prunedAt = now;
        await storage.pruneUptime(now).catch(() => undefined);
      }
      await storage.markSeen(nodeId, now, maxNodes);
    } catch (error) {
      if (slot === writtenSlot) written.delete(nodeId);
      throw error;
    }
  };
}

const NODE = /^[0-9a-f]{64}$/;
// Exactly one `node` parameter, a lowercase hex NodeId; anything else is 400.
export function parseUptimeQuery(url: string) {
  const params = new URL(url).searchParams;
  const node = params.get('node');
  if ([...params.keys()].length !== 1 || node === null || !NODE.test(node))
    indexFail(INDEX_ERRORS.INVALID_QUERY);
  return node;
}

// Slots seen and slots elapsed from `first` to now, counting the current slot.
function window(rows: readonly UptimeRow[], first: number, now: number) {
  const last = slotOf(now);
  let seen = 0;
  for (const row of rows) {
    const base = row.hour * UPTIME.slotsPerHour;
    for (let bit = 0; bit < UPTIME.slotsPerHour; bit++) {
      const slot = base + bit;
      if (slot >= first && slot <= last && row.slots & (1 << bit)) seen++;
    }
  }
  const slots = last - first + 1;
  return {
    seen,
    slots,
    ratio: Math.round((seen / slots) * UPTIME.ratioScale) / UPTIME.ratioScale,
  };
}

// The NodeId's uptime, or null when the index has not seen it within the longest reported window.
export async function uptimePage(
  storage: UptimeStorage,
  nodeId: string,
  now: number,
) {
  const rows = (await storage.seen(nodeId, reportedHour(now))).filter(
    (row) => row.firstAt <= now,
  );
  // The first sighting ever, not the oldest row kept: a seller back after a long absence is not new.
  const first = await storage.firstSeen(nodeId);
  const firstSeenAt = Math.min(
    ...(first !== null && first <= now ? [first] : []),
    ...rows.map((row) => row.firstAt),
  );
  if (!Number.isFinite(firstSeenAt)) return null;
  const firstSlot = slotOf(now - REPORT_DAYS * UPTIME.dayMs) + 1;
  const recent = rows.filter((row) => slotOf(row.lastAt) >= firstSlot);
  const lastSeenAt = recent.length
    ? Math.max(...recent.map((row) => row.lastAt))
    : null;
  return JSON.stringify({
    nodeId,
    firstSeenAt,
    lastSeenAt,
    slotMs: UPTIME.slotMs,
    windows: UPTIME.windowDays.map((days) => ({
      days,
      // A full window holds exactly `days` of slots; a younger seller's starts at its first sighting.
      ...window(
        rows,
        Math.max(slotOf(now - days * UPTIME.dayMs) + 1, slotOf(firstSeenAt)),
        now,
      ),
    })),
    generatedAt: now,
  });
}

const inHours = (hour: number, sinceHour: number, untilHour: number) =>
  hour >= sinceHour && hour < untilHour;

function countOnline(
  nodes: Iterable<Map<number, UptimeRow>>,
  sinceHour: number,
  untilHour: number,
): OnlineRow[] {
  const counts = new Map<number, number[]>();
  for (const hours of nodes)
    for (const row of hours.values()) {
      if (!inHours(row.hour, sinceHour, untilHour)) continue;
      const prior = counts.get(row.hour);
      const bits = slotBits(row.slots);
      counts.set(
        row.hour,
        prior ? prior.map((count, bit) => count + bits[bit]!) : bits,
      );
    }
  return [...counts]
    .sort(([left], [right]) => left - right)
    .map(([hour, slots]) => ({ hour, counts: slots }));
}

function memoryHeartbeat() {
  const alive = new Map<number, number>();
  const days = new Map<number, NetworkDayRow>();
  const hours = new Map<number, NetworkHourRow>();
  return {
    async networkHours(sinceHour: number, untilHour: number) {
      return [...hours.values()]
        .filter((row) => inHours(row.hour, sinceHour, untilHour))
        .sort((left, right) => left.hour - right.hour);
    },
    async saveNetworkHours(rows: readonly NetworkHourRow[]) {
      for (const row of rows) hours.set(row.hour, { ...row });
    },
    async networkDays(firstDay: number) {
      return [...days.values()]
        .filter((row) => row.day >= firstDay)
        .sort((left, right) => left.day - right.day);
    },
    async saveNetworkDay(row: NetworkDayRow) {
      days.set(row.day, { ...row });
    },
    async markAlive(now: number) {
      for (const at of vouchedSlots(now))
        alive.set(hourOf(at), (alive.get(hourOf(at)) ?? 0) | slotBit(at));
    },
    async aliveSlots(sinceHour: number, untilHour: number) {
      return [...alive]
        .filter(([hour]) => inHours(hour, sinceHour, untilHour))
        .sort(([left], [right]) => left - right)
        .map(([hour, slots]) => ({ hour, slots }));
    },
    pruneAlive(now: number) {
      for (const hour of alive.keys())
        if (hour < retainedHour(now)) alive.delete(hour);
      for (const day of days.keys())
        if (day < dayOfHour(retainedHour(now))) days.delete(day);
      for (const hour of hours.keys())
        if (hour < retainedHour(now)) hours.delete(hour);
    },
  };
}

// The in-memory adapter's uptime rows (storage.ts), with their pruning.
export function memoryUptime() {
  const nodes = new Map<string, Map<number, UptimeRow>>();
  const first = new Map<string, number>();
  const { pruneAlive, ...heartbeat } = memoryHeartbeat();
  return {
    ...heartbeat,
    async onlineSlots(sinceHour: number, untilHour: number) {
      return countOnline(nodes.values(), sinceHour, untilHour);
    },
    async firstSeen(nodeId: string) {
      return first.get(nodeId) ?? null;
    },
    async pruneUptime(now: number) {
      for (const [id, hours] of nodes) {
        for (const hour of hours.keys())
          if (hour < retainedHour(now)) hours.delete(hour);
        if (!hours.size) nodes.delete(id);
      }
      pruneAlive(now);
    },
    async markSeen(
      nodeId: string,
      now: number,
      maxNodes: number = DISCOVERY_INDEX_LIMITS.maxNodes,
    ) {
      // Historical first sightings stay immutable under identity churn: optional uptime simply stops
      // admitting new identities at capacity, without blocking ordinary discovery publication.
      if (!first.has(nodeId) && first.size >= maxNodes) return;
      first.set(nodeId, Math.min(first.get(nodeId) ?? now, now));
      const hours = nodes.get(nodeId) ?? new Map<number, UptimeRow>();
      nodes.set(nodeId, hours);
      const prior = hours.get(hourOf(now));
      hours.set(hourOf(now), {
        hour: hourOf(now),
        slots: (prior?.slots ?? 0) | slotBit(now),
        firstAt: Math.min(prior?.firstAt ?? now, now),
        lastAt: Math.max(prior?.lastAt ?? now, now),
      });
    },
    async sightings(sinceHour: number, limit: number) {
      return [...first]
        .sort(([left], [right]) => (left < right ? -1 : 1))
        .slice(0, limit)
        .map(([nodeId, firstAt]) => {
          const recent = [...(nodes.get(nodeId)?.values() ?? [])].filter(
            (row) => row.hour >= sinceHour,
          );
          return {
            nodeId,
            firstAt,
            lastAt: recent.length
              ? Math.max(...recent.map((row) => row.lastAt))
              : null,
          };
        });
    },
    async seen(nodeId: string, sinceHour: number) {
      return [...(nodes.get(nodeId)?.values() ?? [])]
        .filter((row) => row.hour >= sinceHour)
        .sort((left, right) => left.hour - right.hour);
    },
  };
}
