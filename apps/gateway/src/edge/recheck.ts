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
import { channelCost, priceFor } from '../managed-pricing';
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
  input_rate: z.string(),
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

async function claim(db: D1Database, sellers: string[], now: number) {
  const before = now - MANAGED_POLICY.nextCheck;
  const eligible = sellers.map(() => '?').join(',');
  return db
    .prepare(
      'UPDATE managed_calls SET checked=? WHERE id IN (' +
        'SELECT m.id FROM managed_calls m JOIN credit_ledger l ON l.operation=? || m.id ' +
        'WHERE m.transport=? AND m.resolved IS NULL AND m.review<=? AND (m.checked IS NULL OR m.checked<=?) ' +
        'AND m.seller IN (' +
        eligible +
        ') AND l.owner=m.owner AND l.kind=? AND l.ref=m.id AND l.amount=m.ceiling ' +
        'AND m.ceiling<=(SELECT held FROM credit_ledger WHERE owner=m.owner ORDER BY seq DESC LIMIT 1) ' +
        'ORDER BY m.checked,m.review,m.id LIMIT ?) ' +
        'RETURNING id,owner,key_id,created,seller,alias,model,input_rate,output_rate,max_input,max_output,ceiling',
    )
    .bind(
      now,
      CREDIT_EVENT.HOLD + '/',
      MANAGED_TRANSPORT.HTTPS,
      before,
      before,
      ...sellers,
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
  if (!route) return;
  const { id, owner, seller, model, alias } = call;
  const price = {
    alias,
    model,
    inputAtomicPerMtok: call.input_rate,
    outputAtomicPerMtok: call.output_rate,
    maxInputTokens: call.max_input,
    maxOutputTokens: call.max_output,
  };
  const counts = { input: call.max_input, output: call.max_output };
  if (priceFor(price, counts) !== call.ceiling) return;
  const reply = await bridge(
    route.account,
    COMMANDS.RECEIPT,
    { seller, requestId: id },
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
    if (unsent.safeParse(data).success) {
      await resolveHold(db, entry, null);
      await recordUsage(db, call, null);
    }
    return;
  }
  if (reply.status !== STATUS.OK || data.seller !== seller) return;
  const evidence = evidenceFor(data, { ...route, price }, call.max_output, id);
  const payment = data[BUYER_API.PAYMENT_FIELD];
  if (
    !record(payment) ||
    typeof payment.maxAtomic !== 'string' ||
    payment.maxAtomic !== String(channelCost(price, counts)) ||
    evidence.costMicros > call.ceiling
  )
    return;
  await resolveHold(db, entry, evidence);
  await recordUsage(db, call, evidence);
}

async function recordUsage(
  db: D1Database,
  call: Pending,
  counts: { input: number; output: number } | null,
) {
  await db
    .prepare(
      'UPDATE requests SET input=COALESCE(?,input),output=COALESCE(?,output),status=CASE WHEN status=? THEN ? ELSE status END WHERE id=? AND owner=? AND key_id=? AND provider=? AND model=?',
    )
    .bind(
      counts?.input ?? null,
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
  for (const route of managedRoutes(bindings)) {
    if (route.transport === MANAGED_TRANSPORT.HTTPS)
      routes.set(route.seller, route);
  }
  if (!routes.size) return;
  const { results } = await claim(bindings.DB, [...routes.keys()], now);
  const { parallel } = RECEIPT_RECOVERY;
  for (let start = 0; start < results.length; start += parallel) {
    const rows = results.slice(start, start + parallel);
    await Promise.allSettled(
      rows.map((row) => recover(bindings.DB, bridge, routes, row)),
    );
  }
}
