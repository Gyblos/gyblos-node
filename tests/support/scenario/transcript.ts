import { createHash } from 'node:crypto';
import { appendFile, mkdir, readFile, writeFile } from 'node:fs/promises';
import { dirname } from 'node:path';

import { SCENARIO_ALIASES, SCENARIO_TOOL } from './constants';
import type {
  DiagnosticEvent,
  JournalEvent,
  JournalState,
  ScenarioEvent,
  TranscriptRecord,
} from './types';

const BASE58 = /^[1-9A-HJ-NP-Za-km-z]{32,44}$/;
const BASE58_INLINE = /[1-9A-HJ-NP-Za-km-z]{32,88}/g;
const HEX_INLINE = /[0-9a-f]{64}/g;
const UUID = /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/gi;
const EPOCH_MS = 1_000_000_000_000;
const EPOCH_SECONDS = 1_000_000_000;
const JOURNAL_FIELDS = [
  'state',
  'cumulativeAtomic',
  'depositAtomic',
  'refundedAtomic',
  'uncertain',
  'pending',
  'settledPartial',
] as const;

function stable(value: unknown, alias: (source: string) => string): unknown {
  if (Array.isArray(value)) return value.map((item) => stable(item, alias));
  if (value === null || typeof value !== 'object') {
    if (typeof value === 'string')
      return BASE58.test(value)
        ? alias(value)
        : value
            .replace(HEX_INLINE, (token) => alias(token))
            .replace(BASE58_INLINE, (token) => alias(token))
            .replace(UUID, SCENARIO_ALIASES.uuid);
    if (typeof value === 'number') {
      if (value >= EPOCH_MS) return SCENARIO_ALIASES.epochMs;
      if (value >= EPOCH_SECONDS && Number.isInteger(value))
        return SCENARIO_ALIASES.epochSeconds;
    }
    return value;
  }
  const source = value as Record<string, unknown>;
  return Object.fromEntries(
    Object.keys(source)
      .sort()
      .map((key) => [key, stable(source[key], alias)]),
  );
}

export class Transcript {
  private readonly aliases = new Map<string, string>();
  private sequence = 0;
  private clock = 0;

  constructor(
    readonly path: string,
    readonly scenario: string,
  ) {}

  alias(source: string) {
    const known = this.aliases.get(source);
    if (known) return known;
    const created = `${SCENARIO_ALIASES.id}-${this.aliases.size + 1}`;
    this.aliases.set(source, created);
    return created;
  }

  canonical(value: unknown) {
    return stable(value, (source) => this.alias(source));
  }

  digest(value: unknown) {
    const bytes = JSON.stringify(this.canonical(value));
    return (
      SCENARIO_TOOL.digestPrefix +
      createHash('sha256').update(bytes).digest('hex')
    );
  }

  async start() {
    await mkdir(dirname(this.path), { recursive: true });
    await writeFile(this.path, '');
    await this.emit({
      kind: 'run',
      scenario: this.scenario,
      tool: SCENARIO_TOOL.version,
      startedAt: new Date().toISOString(),
    });
  }

  async step(name: string) {
    this.clock += SCENARIO_TOOL.virtualStepMs;
    await this.emit({ kind: 'step', name });
  }

  async http(
    method: string,
    path: string,
    status: number,
    request: unknown,
    response: unknown,
  ) {
    await this.emit({
      kind: 'http',
      method,
      path,
      status,
      requestDigest: this.digest(request),
      responseDigest: this.digest(response),
    });
  }

  async journal(
    channel: string,
    before: JournalState | null,
    after: JournalState | null,
  ) {
    const changed = JOURNAL_FIELDS.flatMap((field) => {
      const from = before?.[field] ?? null;
      const to = after?.[field] ?? null;
      return from === to ? [] : [{ field, before: from, after: to }];
    });
    await this.emit({ kind: 'journal', channel, changed, before, after });
  }

  async chain(label: string, sends: number) {
    await this.emit({ kind: 'chain', label, sends });
  }

  async diagnostic(record: Omit<DiagnosticEvent, 'kind'>) {
    await this.emit({ kind: 'diagnostic', ...record });
  }

  private async emit(event: ScenarioEvent) {
    const record: TranscriptRecord = {
      seq: this.sequence++,
      t: this.clock,
      ...event,
    };
    await appendFile(this.path, `${JSON.stringify(record)}\n`);
  }

  async read(): Promise<TranscriptRecord[]> {
    const text = await readFile(this.path, 'utf8');
    return text
      .split('\n')
      .filter(Boolean)
      .map((line) => JSON.parse(line) as TranscriptRecord);
  }
}

export function journalState(entry: {
  stored?: {
    snapshot?: {
      channelId?: string;
      state?: string;
      cumulativeAtomic?: string;
    };
    pending?: boolean;
    interruptedQuestions?: string[];
  };
  uncertain: boolean;
  refundedAtomic: string;
  terms: { depositAtomic: string };
}): JournalState {
  return {
    state:
      entry.stored?.snapshot?.state ??
      (entry.stored === undefined ? 'absent' : 'opening'),
    cumulativeAtomic: entry.stored?.snapshot?.cumulativeAtomic ?? '0',
    depositAtomic: entry.terms.depositAtomic,
    refundedAtomic: entry.refundedAtomic,
    uncertain: entry.uncertain,
    pending: entry.stored?.pending === true,
    settledPartial: !!entry.stored?.interruptedQuestions?.length,
  };
}
