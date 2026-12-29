import * as z from 'zod/mini';

import {
  ACTION,
  CLIENT_LIMIT,
  CLIENT_OUTCOME,
  EVENT,
  LIMIT,
  RESULT,
  VERSION,
} from './constants';
import { deliver } from './delivery';

export { ACTION, EVENT, LANDING, LIMIT, RESULT, VERSION } from './constants';

export { createClientMeter, type ClientMeter } from './client';
const ms = z.int().check(z.gte(0), z.lte(CLIENT_LIMIT.duration));
const reading = z
  .strictObject({
    streamed: z.boolean(),
    outcome: z.enum(CLIENT_OUTCOME),
    firstTextMs: z.nullable(ms),
    durationMs: ms,
  })
  .check(
    z.refine(({ streamed, outcome, firstTextMs, durationMs }) => {
      if (firstTextMs !== null)
        return (
          streamed &&
          firstTextMs <= durationMs &&
          outcome !== CLIENT_OUTCOME.empty &&
          outcome !== CLIENT_OUTCOME.failed
        );
      return (
        outcome !== CLIENT_OUTCOME.interrupted &&
        (!streamed || outcome !== CLIENT_OUTCOME.complete)
      );
    }),
  );
const base = {
  version: z.literal(VERSION),
  id: z.uuidv4(),
  time: z.int().check(z.nonnegative()),
};
const schema = z.discriminatedUnion('name', [
  z.strictObject({
    ...base,
    name: z.literal(EVENT.RESPONSE),
    properties: reading,
  }),
  z.strictObject({
    ...base,
    name: z.literal(EVENT.ARRIVAL),
    properties: z.strictObject({ ticket: z.uuidv4().check(z.lowercase()) }),
  }),
  z.strictObject({
    ...base,
    name: z.literal(EVENT.ACTION),
    properties: z.strictObject({ surface: z.enum(ACTION) }),
  }),
  z.strictObject({
    ...base,
    name: z.literal(EVENT.LOGIN),
    properties: z.strictObject({ provider: z.literal('github') }),
  }),
  z.strictObject({
    ...base,
    name: z.literal(EVENT.COPY),
    properties: z.strictObject({
      language: z.enum(['python', 'typescript', 'curl']),
    }),
  }),
  z.strictObject({
    ...base,
    name: z.literal(EVENT.TOPUP),
    properties: z.strictObject({ surface: z.literal('balance') }),
  }),
]);
type Intent = z.infer<typeof schema>;
type Arguments<T extends Intent = Intent> = T extends Intent
  ? [name: T['name'], properties: T['properties']]
  : never;
const batch = z.array(schema).check(z.minLength(1), z.maxLength(LIMIT.batch));
export function parseBatch(body: string, received: number) {
  if (
    !Number.isSafeInteger(received) ||
    received < 0 ||
    body.length > LIMIT.bytes ||
    new TextEncoder().encode(body).length > LIMIT.bytes
  )
    return null;
  try {
    const parsed = batch.safeParse(JSON.parse(body));
    if (!parsed.success) return null;
    const seen = new Set<string>();
    for (const item of parsed.data) {
      if (seen.has(item.id) || Math.abs(item.time - received) > LIMIT.skew)
        return null;
      seen.add(item.id);
    }
    return parsed.data;
  } catch {
    return null;
  }
}
interface BrowserOptions {
  consent: () => boolean;
  now: () => number;
  id: () => string;
  send: (body: string, signal: AbortSignal) => Promise<boolean>;
}
export function createBrowser(options?: BrowserOptions) {
  const queue: Intent[] = [];
  const lost = { withdrawn: 0, failed: 0, full: 0, invalid: 0 };
  let active: AbortController | undefined;
  let flight: Promise<void> | undefined;
  let generation = 0;
  function withdraw() {
    generation++;
    lost.withdrawn += queue.length;
    queue.length = 0;
    active?.abort();
  }
  function enabled() {
    if (allowed(options)) return true;
    withdraw();
    return false;
  }
  function invalid() {
    lost.invalid++;
    return RESULT.INVALID;
  }
  function track(...[name, properties]: Arguments) {
    if (!options || !enabled()) return RESULT.DISABLED;
    if (queue.length >= LIMIT.capacity) {
      lost.full++;
      return RESULT.FULL;
    }
    const event = makeIntent(options, name, properties);
    if (!event) return invalid();
    queue.push(event);
    return RESULT.QUEUED;
  }
  async function attempt(body: string) {
    if (!options) return false;
    const controller = new AbortController();
    active = controller;
    const delivered = await deliver(controller, (signal) =>
      options.send(body, signal),
    );
    active = undefined;
    return delivered;
  }
  async function drain() {
    const start = generation;
    let remaining = queue.length;
    while (remaining > 0 && generation === start && enabled()) {
      const group = queue.slice(0, Math.min(remaining, LIMIT.batch));
      const body = JSON.stringify(group);
      let ok = false;
      if (body.length <= LIMIT.bytes) {
        ok = await attempt(body);
        if (!ok && generation === start && enabled()) ok = await attempt(body);
      }
      if (start !== generation) return;
      if (!ok) lost.failed += group.length;
      queue.splice(0, group.length);
      remaining -= group.length;
    }
  }
  function flush(): Promise<void> {
    if (flight) return flight.then(() => (queue.length ? flush() : undefined));
    flight = Promise.resolve()
      .then(drain)
      .finally(() => {
        flight = undefined;
      });
    return flight;
  }
  return { track, flush, withdraw, losses: () => ({ ...lost }) };
}

function allowed(options?: BrowserOptions) {
  try {
    return options?.consent() === true;
  } catch {
    return false;
  }
}
function makeIntent(
  options: BrowserOptions,
  name: Intent['name'],
  properties: Intent['properties'],
) {
  try {
    const parsed = schema.safeParse({
      version: VERSION,
      name,
      properties,
      id: options.id(),
      time: options.now(),
    });
    return parsed.success ? parsed.data : null;
  } catch {
    return null;
  }
}

export function isReference(value: unknown): value is string {
  return (
    typeof value === 'string' &&
    value === value.toLowerCase() &&
    z.uuidv4().safeParse(value).success
  );
}
