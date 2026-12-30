import assert from 'node:assert/strict';
import { AsyncLocalStorage } from 'node:async_hooks';

type SyncPhase = 'clone' | 'validate' | 'serialize' | 'budget' | 'prepare';
type AsyncPhase =
  | 'sign'
  | 'verify'
  | 'edSign'
  | 'edVerify'
  | 'mint'
  | 'channel'
  | 'lock'
  | 'holdPublish'
  | 'publish'
  | 'write'
  | 'fileSync'
  | 'rename'
  | 'dirSync';
type Phase = SyncPhase | AsyncPhase;
interface Span {
  start: number;
  end: number;
  phase: Phase;
}
function union(spans: Span[]) {
  let end = 0;
  let total = 0;
  for (const item of spans.sort((a, b) => a.start - b.start)) {
    total += Math.max(0, item.end - Math.max(end, item.start));
    end = Math.max(end, item.end);
  }
  return total;
}
function ms(value: number) {
  return Math.round(value * 1000) / 1000;
}
function summary(spans: Span[]) {
  const sorted = spans.map((s) => s.end - s.start).sort((a, b) => a - b);
  const count = sorted.length;
  return {
    count,
    totalMs: ms(sorted.reduce((a, b) => a + b, 0)),
    coveredMs: ms(union(spans)),
    p50Ms: ms(sorted[Math.ceil(count * 0.5) - 1]!),
    p95Ms: ms(sorted[Math.ceil(count * 0.95) - 1]!),
  };
}
export function createCosts(clock = () => performance.now()) {
  const spans: Span[] = [];
  const parent = new AsyncLocalStorage<AsyncPhase>();
  let active = false;
  let elapsed = 0;
  let cpu = 0;
  let bytes = 0;
  let snapshotBytes = 0;
  function sync<A extends unknown[], T>(
    phase: SyncPhase,
    run: (...args: A) => T,
  ) {
    return (...args: A) => {
      if (!active) return run(...args);
      const start = clock();
      let result: T;
      try {
        result = run(...args);
      } finally {
        spans.push({ phase, start, end: clock() });
      }
      if (phase === 'serialize' && typeof result === 'string')
        bytes += Buffer.byteLength(result);
      return result;
    };
  }
  function timed<A extends unknown[], T>(
    phase: AsyncPhase,
    run: (...args: A) => Promise<T>,
    within?: AsyncPhase,
  ) {
    return (...args: A) => {
      if (!active || (within && parent.getStore() !== within))
        return run(...args);
      const start = clock();
      const finish = () => {
        spans.push({ phase, start, end: clock() });
      };
      try {
        const result = within ? run(...args) : parent.run(phase, run, ...args);
        const text = args[0];
        if (phase === 'write' && typeof text === 'string') {
          const size = Buffer.byteLength(text);
          return result.finally(finish).then((value) => {
            snapshotBytes += size;
            return value;
          });
        }
        return result.finally(finish);
      } catch (error) {
        finish();
        throw error;
      }
    };
  }
  async function burst<T>(run: () => Promise<T>) {
    assert.ok(!active);
    active = true;
    const usage = process.threadCpuUsage();
    const start = clock();
    try {
      return await run();
    } finally {
      elapsed += clock() - start;
      const used = process.threadCpuUsage(usage);
      cpu += (used.user + used.system) / 1000;
      active = false;
    }
  }
  function report() {
    assert.ok(!active);
    const phases: Partial<Record<Phase, ReturnType<typeof summary>>> = {};
    for (const name of new Set(spans.map((s) => s.phase))) {
      phases[name] = summary(spans.filter((s) => s.phase === name));
    }
    const data = {
      elapsedMs: ms(elapsed),
      threadMs: ms(cpu),
      coveredMs: ms(union(spans)),
      flushMs: ms(
        union(
          spans.filter(
            ({ phase }) => phase === 'fileSync' || phase === 'dirSync',
          ),
        ),
      ),
      journalSyncMs: ms(
        union(
          spans.filter(
            ({ phase }) =>
              phase === 'clone' ||
              phase === 'serialize' ||
              phase === 'prepare' ||
              phase === 'validate' ||
              phase === 'budget',
          ),
        ),
      ),
      bytes,
      snapshotBytes,
      phases,
    };
    spans.length = 0;
    bytes = 0;
    snapshotBytes = 0;
    elapsed = 0;
    cpu = 0;
    return data;
  }
  return { enabled: false, sync, async: timed, burst, report };
}

export const costs = createCosts();
export function validateCosts(
  data: ReturnType<typeof costs.report>,
  requests: number,
) {
  const { phases, bytes } = data;
  const vouchers = phases.sign?.count;
  assert.ok(vouchers && vouchers >= requests);
  for (const phase of ['edSign', 'edVerify', 'verify'] as const)
    assert.equal(phases[phase]?.count, vouchers, phase);
  for (const phase of ['mint', 'channel'] as const)
    assert.ok((phases[phase]?.count ?? 0) >= vouchers, phase);
  const holdPublishes = phases.holdPublish?.count ?? 0;
  assert.ok(
    holdPublishes >= 2 * Math.ceil(requests / 16) &&
      holdPublishes <= 2 * requests,
    'holdPublish',
  );
  const writes = 5 * vouchers + holdPublishes;
  const transitions = 5 * vouchers + 2 * requests;
  assert.equal(phases.validate?.count, transitions, 'validate');
  for (const phase of [
    'publish',
    'write',
    'fileSync',
    'rename',
    'serialize',
    'prepare',
  ] as const)
    assert.equal(phases[phase]?.count, writes, phase);
  if (process.platform !== 'win32')
    assert.equal(phases.dirSync?.count, writes, 'dirSync');
  assert.ok(data.snapshotBytes > 0 && data.snapshotBytes <= bytes);
  assert.ok((phases.clone?.count ?? 0) >= 2 * transitions, 'clone');
  assert.ok((phases.lock?.count ?? 0) >= writes + vouchers, 'lock');
  assert.equal(phases.budget?.count, 2 * requests, 'budget');
}
