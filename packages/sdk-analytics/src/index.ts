import * as z from 'zod/mini';

import { EVENT, VERSION } from './constants';
import { deliver } from './delivery';

export * from './browser';

const fact = z.strictObject({
  version: z.literal(VERSION),
  owner: z.uuidv4(),
  operation: z.uuidv4(),
  time: z.int().check(z.nonnegative()),
  name: z.enum([
    EVENT.SESSION,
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
