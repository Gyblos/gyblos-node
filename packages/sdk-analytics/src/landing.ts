import { z } from 'zod/mini';

import { CAMPAIGN, LANDING, SOURCE, VERSION } from './constants';
import { reference } from './reference';

const shared = {
  version: z.literal(VERSION),
  view: reference,
};
const landing = z.discriminatedUnion('kind', [
  z.strictObject({
    ...shared,
    kind: z.literal(LANDING.view),
    source: z.enum(SOURCE),
    referrer: z.enum(SOURCE),
    campaign: z.enum(CAMPAIGN),
    language: z.enum(['en', 'es']),
  }),
  z.strictObject({ ...shared, kind: z.literal(LANDING.click) }),
  z.strictObject({ ...shared, kind: z.literal(LANDING.withdraw) }),
]);
export function parseLanding(body: unknown) {
  if (
    typeof body !== 'string' ||
    body.length > LANDING.bytes ||
    new TextEncoder().encode(body).length > LANDING.bytes
  )
    return null;
  try {
    const parsed = landing.safeParse(JSON.parse(body));
    return parsed.success ? parsed.data : null;
  } catch {
    return null;
  }
}
