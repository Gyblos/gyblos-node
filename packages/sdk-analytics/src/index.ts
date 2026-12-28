import * as z from 'zod/mini';

import { EVENT, LIMIT, VERSION } from './constants';
import { deliver } from './delivery';

export * from './browser';

const fact = z.strictObject({
  version: z.literal(VERSION),
  owner: z.uuidv4(),
  operation: z.uuidv4(),
  time: z.int().check(z.nonnegative()),
  name: z.enum([
    EVENT.VISIT,
    EVENT.SESSION,
    EVENT.PLAYED,
    EVENT.ORDER,
    EVENT.KEY,
    EVENT.SIGNUP,
    EVENT.REVOKED,
    EVENT.EXTERNAL,
    EVENT.CREDIT,
  ]),
});
export type Fact = z.infer<typeof fact>;
export function parseFact(input: unknown) {
  const parsed = fact.safeParse(input);
  return parsed.success ? parsed.data : null;
}
const many = z.array(fact).check(z.minLength(1), z.maxLength(LIMIT.facts));
export function isReference(value: unknown): value is string {
  return (
    typeof value === 'string' &&
    value === value.toLowerCase() &&
    z.uuidv4().safeParse(value).success
  );
}
export function parseFacts(value: unknown) {
  const parsed = many.safeParse(value);
  return parsed.success ? parsed.data : null;
}
export function deliverRemoval(
  reference: string,
  send: (reference: string) => Promise<boolean>,
) {
  return isReference(reference)
    ? deliver(new AbortController(), () => send(reference))
    : Promise.resolve(false);
}
export async function deliverFacts(
  input: unknown,
  send: (body: string, signal: AbortSignal) => Promise<boolean>,
) {
  const items = parseFacts(input);
  if (!items) return false;
  return deliver(new AbortController(), (signal) =>
    send(JSON.stringify(items), signal),
  );
}
export function createServer({
  owner,
  now,
  sink,
}: {
  owner: string;
  now: () => number;
  sink: (event: Fact, signal: AbortSignal) => Promise<boolean>;
}) {
  async function record(name: Fact['name'], operation: string) {
    try {
      const event = parseFact({
        version: VERSION,
        owner,
        name,
        operation,
        time: now(),
      });
      return (
        event !== null &&
        (await deliver(new AbortController(), (signal) => sink(event, signal)))
      );
    } catch {
      return false;
    }
  }
  return { record };
}
