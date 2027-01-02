import { z } from 'zod';

import { BUYER_API } from '@gyblos/protocol/buyer-api';
import type { D1Database, D1Row } from '@gyblos/worker/d1';

import {
  COMMANDS,
  CREDIT_EVENT,
  ERRORS,
  JSON_TYPE,
  LIMITS,
  MANAGED_POLICY,
  MANAGED_TRANSPORT,
  PROVIDERS,
  RESULT,
  STATUS,
} from '../constants';
import { limitedText, parseJson, record } from '../contract';
import { RECEIPT_RECOVERY } from '../managed-constants';
import {
  channelCost,
  grossPrices,
  nativeReceipt,
  nativeRelease,
  priceFor,
} from '../managed-pricing';
import type { Counts } from '../usage';
import { resolveHold } from './holds';
import { evidenceFor } from './managed';
import { managedRoutes, type ManagedRoute } from './pool';
import type { GatewayEnv, GatewayPorts } from './types';

const stored = z.object({
  id: z.uuidv4(),
  owner: z.string().min(1),
  key_id: z.string().min(1),
  created: z.int().nonnegative(),
  seller: z.string(),
  alias: z.string().min(1),
  model: z.string().min(1),
  transport: z.enum(MANAGED_TRANSPORT),
  input_rate: z.string(),
  cached_input_rate: z.string().nullable(),
  output_rate: z.string(),
  max_input: z.int().positive(),
  max_output: z.int().positive().max(LIMITS.tokens),
  ceiling: z.int().positive(),
});
const unsent = z.strictObject({
  lineId: z.uuidv4(),
  error: z.strictObject({
    code: z.literal(ERRORS.UNAVAILABLE).optional(),
    [BUYER_API.NEVER_SENT_FIELD]: z.literal(true),
  }),
});
type Pending = z.infer<typeof stored>;
type Bridge = GatewayPorts['bridge'];

async function claim(
  db: D1Database,
  routes: Map<string, ManagedRoute>,
  now: number,
) {
  const before = now - MANAGED_POLICY.nextCheck;
  const eligible = Array.from(routes.values(), ({ seller, transport }) => [
    seller,
    transport,
  ]);
  return db
    .prepare(
      'UPDATE managed_calls SET checked=? WHERE id IN (' +
        'SELECT m.id FROM managed_calls m JOIN credit_ledger l ON l.operation=? || m.id ' +
        'WHERE m.resolved IS NULL AND m.review<=? AND (m.checked IS NULL OR m.checked<=?) ' +
        "AND (m.seller,m.transport) IN (SELECT json_extract(value,'$[0]'),json_extract(value,'$[1]') FROM json_each(?)) " +
        'AND l.owner=m.owner AND l.kind=? AND l.ref=m.id AND l.amount=m.ceiling ' +
        'AND m.ceiling<=(SELECT held FROM credit_ledger WHERE owner=m.owner ORDER BY seq DESC LIMIT 1) ' +
        'ORDER BY m.checked,m.review,m.id LIMIT ?) ' +
        'RETURNING id,owner,key_id,created,seller,alias,model,transport,input_rate,cached_input_rate,output_rate,max_input,max_output,ceiling',
    )
    .bind(
      now,
      CREDIT_EVENT.HOLD + '/',
      before,
      before,
      JSON.stringify(eligible),
      CREDIT_EVENT.HOLD,
      MANAGED_POLICY.recoverPerSweep,
    )
    .all();
}

async function recover(
  db: D1Database,
  bridge: Bridge,
  routes: Map<string, ManagedRoute>,
  row: D1Row,
) {
  const call = stored.parse(row);
  const route = routes.get(call.seller);
  if (!route || route.transport !== call.transport) return;
  const { id, owner, seller, model, alias } = call;
  const price = {
    alias,
    model,
    inputAtomicPerMtok: call.input_rate,
    ...(call.cached_input_rate !== null && {
      cachedInputAtomicPerMtok: call.cached_input_rate,
    }),
    outputAtomicPerMtok: call.output_rate,
    maxInputTokens: call.max_input,
    maxOutputTokens: call.max_output,
  };
  const counts = { input: call.max_input, output: call.max_output };
  if (priceFor(price, counts) !== call.ceiling) return;
  const maxAtomic = String(channelCost(price, counts));
  const line = { seller, requestId: id };
  const lookup =
    route.transport === MANAGED_TRANSPORT.NATIVE
      ? { ...line, model, prices: grossPrices(price), maxAtomic }
      : undefined;
  const reply = await bridge(
    route.account,
    COMMANDS.RECEIPT,
    lookup ?? line,
    AbortSignal.timeout(LIMITS.metadataTimeout),
  );
  if (reply.headers.get('content-type')?.split(';')[0] !== JSON_TYPE) {
    await reply.body?.cancel();
    return;
  }
  const data = parseJson(await limitedText(reply, LIMITS.console));
  if (!record(data) || data.lineId !== id) return;
  const entry = { id, owner, started: call.created };
  if (reply.status === STATUS.UNPROCESSABLE) {
    if (lookup) nativeRelease(data, lookup);
    else if (!unsent.safeParse(data).success) return;
    await resolveHold(db, entry, null);
    await recordUsage(db, call, null);
    return;
  }
  if (reply.status !== STATUS.OK || data.seller !== seller) return;
  if (lookup) nativeReceipt(data, lookup);
  const evidence = evidenceFor(data, { ...route, price }, call.max_output, id);
  const payment = data[BUYER_API.PAYMENT_FIELD];
  if (
    !record(payment) ||
    typeof payment.maxAtomic !== 'string' ||
    (!lookup && payment.maxAtomic !== maxAtomic) ||
    evidence.costMicros > call.ceiling
  )
    return;
  await resolveHold(db, entry, evidence);
  await recordUsage(db, call, evidence);
}

async function recordUsage(
  db: D1Database,
  call: Pending,
  counts: Counts | null,
) {
  await db
    .prepare(
      'UPDATE requests SET input=COALESCE(?,input),cached_input=COALESCE(?,cached_input),output=COALESCE(?,output),status=CASE WHEN status=? THEN ? ELSE status END WHERE id=? AND owner=? AND key_id=? AND provider=? AND model=?',
    )
    .bind(
      counts?.input ?? null,
      counts?.cachedInputTokens ?? null,
      counts?.output ?? null,
      RESULT.RUNNING,
      RESULT.INTERRUPTED,
      call.id,
      call.owner,
      call.key_id,
      PROVIDERS.MANAGED,
      call.alias,
    )
    .run();
}

export async function recheckReceipts(
  bindings: GatewayEnv,
  bridge: Bridge,
  now: number,
) {
  const routes = new Map<string, ManagedRoute>();
  for (const route of managedRoutes(bindings)) routes.set(route.seller, route);
  if (!routes.size) return;
  const { results } = await claim(bindings.DB, routes, now);
  const { parallel } = RECEIPT_RECOVERY;
  for (let start = 0; start < results.length; start += parallel) {
    const rows = results.slice(start, start + parallel);
    await Promise.allSettled(
      rows.map((row) => recover(bindings.DB, bridge, routes, row)),
    );
  }
}
