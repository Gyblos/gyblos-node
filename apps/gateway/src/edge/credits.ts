import { CREDITS, ERRORS, METHODS, STATUS, type Method } from '../constants';
import { uuid } from '../wire';
import { browser, type Scope } from './auth';
import { cardEnabled, cardWebhook, checkCard, checkout } from './card';
import { payload, reject } from './http';
import { creditSummary, findOrder, openOrder, unpaidOrders } from './ledger';
import type { GatewayEnv, GatewayPorts } from './types';
import { checkUsdc, nativeEnabled, paymentLink, referenceKey } from './usdc';

function enabled(bindings: GatewayEnv) {
  if (bindings.CREDITS_ENABLED !== CREDITS.enabled)
    return reject(ERRORS.MISSING, STATUS.MISSING);
}
function available(bindings: GatewayEnv, method: unknown): method is Method {
  return (
    (method === METHODS.CARD && cardEnabled(bindings)) ||
    (method === METHODS.USDC && nativeEnabled(bindings))
  );
}
function purchasable(bindings: GatewayEnv, method: unknown): method is Method {
  return (
    bindings.TOPUPS_ENABLED === CREDITS.enabled && available(bindings, method)
  );
}
export async function credits(context: Scope) {
  enabled(context.env);
  const { owner } = await browser(context);
  const checks = Object.values(METHODS).filter((method) =>
    available(context.env, method),
  );
  return context.json({
    ...(await creditSummary(context.env, owner)),
    methods: checks.filter((method) => purchasable(context.env, method)),
    checks,
  });
}
export async function createOrder(context: Scope, ports: GatewayPorts) {
  const bindings = context.env;
  enabled(bindings);
  const { owner } = await browser(context);
  const value = await payload(context.req.raw);
  const { id, method, cents, confirm } = value;
  if (
    !uuid(id) ||
    confirm !== true ||
    !purchasable(bindings, method) ||
    Object.keys(value).some(
      (field) => !['id', 'method', 'cents', 'confirm'].includes(field),
    ) ||
    typeof cents !== 'number' ||
    !Number.isSafeInteger(cents) ||
    cents < CREDITS.minCents ||
    cents > CREDITS.maxCents
  )
    return reject();
  const card = method === METHODS.CARD;
  const order = await openOrder(bindings.DB, {
    id,
    owner,
    cents,
    method,
    reference: card ? null : referenceKey(),
    recipient: card ? null : (bindings.USDC_RECIPIENT ?? null),
  });
  if (order.credited) return context.json({ id, credited: true });
  return context.json({
    id,
    method,
    cents,
    ...(card ? await checkout(order, bindings, ports) : paymentLink(order)),
  });
}
export async function checkOrder(context: Scope, ports: GatewayPorts) {
  const bindings = context.env;
  enabled(bindings);
  const { owner } = await browser(context);
  const value = await payload(context.req.raw);
  if (!uuid(value.id) || Object.keys(value).some((key) => key !== 'id'))
    return reject();
  const order = await findOrder(bindings.DB, value.id, owner);
  if (!order) return reject(ERRORS.MISSING, STATUS.MISSING);
  if (order.credited) return context.json({ credited: true });
  if (!available(bindings, order.method))
    return reject(ERRORS.CONFIG, STATUS.DOWN);
  const credited =
    order.method === METHODS.CARD
      ? await checkCard(order, bindings, ports)
      : await checkUsdc(order, bindings, ports);
  return context.json({ credited });
}
export async function webhook(context: Scope, ports: GatewayPorts) {
  enabled(context.env);
  return cardWebhook(context.req.raw, context.env, ports);
}
export async function reconcileTopups(
  bindings: GatewayEnv,
  ports: GatewayPorts,
  now: number,
) {
  if (bindings.CREDITS_ENABLED !== CREDITS.enabled) return;
  for (const method of Object.values(METHODS)) {
    if (!available(bindings, method)) continue;
    const orders = await unpaidOrders(bindings.DB, method, now);
    const verify = method === METHODS.CARD ? checkCard : checkUsdc;
    await Promise.allSettled(
      orders.map((order) => verify(order, bindings, ports)),
    );
  }
}
