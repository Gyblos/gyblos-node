import * as z from 'zod/mini';

import { isReference } from './browser';
import { EVENT, LIMIT, VERSION } from './constants';
import { deliver } from './delivery';
import { reference } from './reference';

export * from './browser';
export { AUDIT } from './constants';
export { deliverySummary } from './health';
export { parseLanding } from './landing';
export { CAMPAIGN, SOURCE, CLIENT_LIMIT, CLIENT_OUTCOME } from './constants';

const fact = z.strictObject({
  version: z.literal(VERSION),
  owner: reference,
  operation: reference,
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
export function parseFacts(value: unknown) {
  const parsed = many.safeParse(value);
  return parsed.success ? parsed.data : null;
}
export function deliverRemoval(
  key: string,
  send: (reference: string) => Promise<boolean>,
) {
  return isReference(key)
    ? deliver(new AbortController(), () => send(key))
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
