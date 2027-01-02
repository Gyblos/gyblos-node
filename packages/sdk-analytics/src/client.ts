import {
  CLIENT_LIMIT as LIMIT,
  CLIENT_OUTCOME as OUTCOME,
  VERSION,
} from './constants';

export { CLIENT_OUTCOME } from './constants';

export interface ClientReading {
  streamed: boolean;
  outcome: (typeof OUTCOME)[keyof typeof OUTCOME];
  firstTextMs: number | null;
  durationMs: number;
}
interface ClientOptions {
  consent(): boolean;
  now(): number;
  record(value: ClientReading): unknown;
}
function permitted(allowed: () => boolean) {
  try {
    return allowed() === true;
  } catch {
    return false;
  }
}
function timestamp(now: () => number) {
  try {
    const value = now();
    return Number.isFinite(value) && value >= 0 ? value : null;
  } catch {
    return null;
  }
}
const noop = () => undefined;
const inactive = {
  text: noop,
  buffered: noop,
  complete: noop,
  fail: noop,
  cancel: noop,
};
export function createClientMeter(options?: ClientOptions) {
  let generation = 0;
  function start(streamed = true) {
    if (!options || !permitted(options.consent)) return inactive;
    const { now, consent, record } = options;
    const initial = timestamp(now);
    if (initial === null) return inactive;
    const began = initial;
    const epoch = generation;
    let first: number | null = null;
    let finished = false;
    let received = false;
    function text() {
      if (received || finished) return;
      received = true;
      if (!streamed) return;
      first = timestamp(now);
      if (
        first === null ||
        first < began ||
        !permitted(consent) ||
        epoch !== generation
      )
        finished = true;
    }
    function end(outcome: ClientReading['outcome']) {
      if (finished) return;
      finished = true;
      if (epoch !== generation || !permitted(consent)) return;
      const terminal = timestamp(now);
      if (
        terminal === null ||
        terminal < (first ?? began) ||
        terminal - began > LIMIT.duration
      )
        return;
      const firstTextMs = first === null ? null : Math.round(first - began);
      const durationMs = Math.round(terminal - began);
      try {
        void Promise.resolve(
          record({ streamed, outcome, firstTextMs, durationMs }),
        ).catch(noop);
      } catch {
        return;
      }
    }
    return {
      text,
      buffered() {
        if (!received) streamed = false;
      },
      complete: () => end(received ? OUTCOME.complete : OUTCOME.empty),
      fail: () => end(first === null ? OUTCOME.failed : OUTCOME.interrupted),
      cancel: () => end(OUTCOME.cancelled),
    };
  }
  return {
    start,
    withdraw() {
      generation++;
    },
  };
}
export type ClientMeter = ReturnType<typeof createClientMeter>;
function ranks(values: number[]) {
  if (!values.length) return null;
  values.sort((left, right) => left - right);
  const rank = (p: number) =>
    values[Math.ceil((p * values.length) / LIMIT.percent) - 1] ?? null;
  return {
    p50: rank(LIMIT.p50),
    p90: rank(LIMIT.p90),
    p95: rank(LIMIT.p95),
    p99: rank(LIMIT.p99),
  };
}
function summary(values: ClientReading[]) {
  const count = (result: ClientReading['outcome']) =>
    values.filter((reading) => reading.outcome === result).length;
  const successful = values.filter(
    (reading) => reading.outcome === OUTCOME.complete && reading.streamed,
  );
  const measured = successful.flatMap((reading) =>
    reading.firstTextMs === null ? [] : [reading.firstTextMs],
  );
  return {
    version: VERSION,
    samples: values.length,
    streamed: values.filter((reading) => reading.streamed).length,
    completed: count(OUTCOME.complete),
    cancelled: count(OUTCOME.cancelled),
    empty: count(OUTCOME.empty),
    interrupted: count(OUTCOME.interrupted),
    failed: count(OUTCOME.failed),
    measured: measured.length,
    firstTextMs: ranks(measured),
    durationMs: ranks(successful.map((reading) => reading.durationMs)),
  };
}
export type ClientSummary = ReturnType<typeof summary>;
export function createLocalMeter(options: {
  enabled: () => boolean;
  now: () => number;
  save: (value: ClientSummary) => Promise<void>;
}) {
  const recent: ClientReading[] = [];
  let dirty = false;
  let writing: Promise<void> | undefined;
  const snapshot = () => summary(recent);
  async function drain() {
    while (dirty) {
      dirty = false;
      if (!permitted(options.enabled)) return;
      try {
        await options.save(snapshot());
      } catch {
        continue;
      }
    }
  }
  function write() {
    writing ??= Promise.resolve()
      .then(drain)
      .finally(() => {
        writing = undefined;
        if (dirty) write();
      });
  }
  const meter = createClientMeter({
    consent: options.enabled,
    now: options.now,
    record(value) {
      if (recent.length === LIMIT.capacity) recent.shift();
      recent.push(value);
      dirty = true;
      write();
    },
  });
  return {
    start: meter.start,
    snapshot,
    async flush() {
      while (writing) await writing;
    },
    withdraw() {
      dirty = false;
      recent.length = 0;
      meter.withdraw();
    },
  };
}
