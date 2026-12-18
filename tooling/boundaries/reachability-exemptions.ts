export interface ReachabilityExemption {
  readonly source: string;
  readonly reason: string;
  readonly date: string;
}

export const REACHABILITY_EXEMPTIONS: readonly ReachabilityExemption[] = [
  {
    source: 'apps/desktop/src/ui/connection-state.ts',
    reason: 'test-only hook left after the unused Connections screen',
    date: '2026-12-14',
  },
  {
    source: 'apps/desktop/src/ui/startup-state.ts',
    reason: 'test-only startup state, deletion queued with its test',
    date: '2026-12-14',
  },
  {
    source: 'apps/desktop/src/wallet/index.ts',
    reason:
      'barrel only tests and tooling import; removal re-points 37 imports',
    date: '2026-12-14',
  },
  {
    source: 'apps/desktop/src/wallet/setup.ts',
    reason: 'test-only setup coordinator, removal waits on a founder decision',
    date: '2026-12-14',
  },
  {
    source: 'apps/metrics-collector/src/storage-memory.ts',
    reason: 'deliberate Worker test double, ownership undecided',
    date: '2026-12-14',
  },
  {
    source: 'packages/engine-ollama/src/artifacts.ts',
    reason: 'test-only lineage check superseded by the node-side verifier',
    date: '2026-12-14',
  },
  {
    source: 'packages/identity/src/codec.ts',
    reason: 'test and lab byte-level barrel, deletion queued',
    date: '2026-12-14',
  },
  {
    source: 'packages/protocol/src/receipt-upload-v2-parser.ts',
    reason: 'v2 receipt upload superseded by v1, removal needs approval',
    date: '2026-12-14',
  },
  {
    source: 'packages/protocol/src/receipt-upload-v2-types.ts',
    reason: 'v2 receipt upload superseded by v1, removal needs approval',
    date: '2026-12-14',
  },
  {
    source: 'packages/protocol/src/receipt-upload-v2.ts',
    reason: 'v2 receipt upload superseded by v1, removal needs approval',
    date: '2026-12-14',
  },
  {
    source: 'packages/telemetry-console/src/index.ts',
    reason: 'optional sink with no consumer; waits on the telemetry decision',
    date: '2026-12-14',
  },
  {
    source: 'packages/telemetry-otel/src/constants.ts',
    reason:
      'AGENTS.md keeps telemetry-otel until the founder approves its removal',
    date: '2026-12-14',
  },
  {
    source: 'packages/telemetry-otel/src/index.ts',
    reason:
      'AGENTS.md keeps telemetry-otel until the founder approves its removal',
    date: '2026-12-14',
  },
  {
    source: 'packages/telemetry-otel/src/metrics.ts',
    reason:
      'AGENTS.md keeps telemetry-otel until the founder approves its removal',
    date: '2026-12-14',
  },
  {
    source: 'packages/telemetry-otel/src/projection.ts',
    reason:
      'AGENTS.md keeps telemetry-otel until the founder approves its removal',
    date: '2026-12-14',
  },
  {
    source: 'packages/telemetry-otel/src/reader.ts',
    reason:
      'AGENTS.md keeps telemetry-otel until the founder approves its removal',
    date: '2026-12-14',
  },
];
