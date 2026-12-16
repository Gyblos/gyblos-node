interface RecordBase {
  seq: number;
  t: number;
}

export interface RunEvent {
  kind: 'run';
  scenario: string;
  tool: number;
  startedAt: string;
}

export interface StepEvent {
  kind: 'step';
  name: string;
}

export interface HttpEvent {
  kind: 'http';
  method: string;
  path: string;
  status: number;
  requestDigest: string;
  responseDigest: string;
}

export interface JournalState {
  state: string;
  cumulativeAtomic: string;
  depositAtomic: string;
  refundedAtomic: string;
  uncertain: boolean;
  pending: boolean;
  settledPartial: boolean;
}

export interface JournalChange {
  field: string;
  before: string | boolean | null;
  after: string | boolean | null;
}

export interface JournalEvent {
  kind: 'journal';
  channel: string;
  changed: readonly JournalChange[];
  before: JournalState | null;
  after: JournalState | null;
}

export interface ChainEvent {
  kind: 'chain';
  label: string;
  sends: number;
}

export interface DiagnosticEvent {
  kind: 'diagnostic';
  component: string;
  operation: string;
  phase: string;
  code: string;
  level: string;
  outcome: string;
}

export type ScenarioEvent =
  | RunEvent
  | StepEvent
  | HttpEvent
  | JournalEvent
  | ChainEvent
  | DiagnosticEvent;

export type TranscriptRecord = ScenarioEvent & RecordBase;
