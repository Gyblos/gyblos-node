import Stripe from 'stripe';

import {
  ANALYSIS,
  CREDITS,
  ERRORS,
  LIMITS,
  METHODS,
  STATUS,
  STRIPE_EVENTS,
} from '../constants';
import { limitedText, record } from '../contract';
import { uuid } from '../wire';
import { reject } from './http';
import { creditOrder, findOrder, flagPayment, type Order } from './ledger';
import { backgroundSignal, checkoutSignal, reviewSignal } from './signals';
import type { GatewayEnv, GatewayPorts } from './types';

export function cardEnabled(bindings: GatewayEnv): bindings is GatewayEnv & {
  STRIPE_SECRET_KEY: string;
  STRIPE_WEBHOOK_SECRET: string;
} {
  return (
    bindings.CREDITS_ENABLED === CREDITS.enabled &&
    bindings.STRIPE_ENABLED === CREDITS.enabled &&
    !!bindings.STRIPE_SECRET_KEY &&
    !!bindings.STRIPE_WEBHOOK_SECRET
  );
}
function client(bindings: GatewayEnv, ports: GatewayPorts) {
  if (!cardEnabled(bindings)) return reject();
  const transport: typeof fetch = (url, init) =>
    ports.upstream(new Request(url, { ...init, redirect: 'error' }));
  return new Stripe(bindings.STRIPE_SECRET_KEY, {
    httpClient: Stripe.createFetchHttpClient(transport),
    maxNetworkRetries: 0,
    timeout: LIMITS.metadataTimeout,
  });
}
function matches(
  value: unknown,
  order: Order,
): value is Record<string, unknown> {
  return (
    record(value) &&
    order.method === METHODS.CARD &&
    typeof value.id === 'string' &&
    value.id.startsWith('cs_') &&
    value.object === 'checkout.session' &&
    value.mode === 'payment' &&
    value.livemode === true &&
    value.client_reference_id === order.id &&
    value.currency === CREDITS.currency &&
    value.amount_total === order.cents &&
    Array.isArray(value.payment_method_types) &&
    value.payment_method_types.length === 1 &&
    value.payment_method_types[0] === METHODS.CARD
  );
}
export async function checkout(
  order: Order,
  bindings: GatewayEnv,
  ports: GatewayPorts,
) {
  const sessions = client(bindings, ports).checkout.sessions;
  const back = bindings.ORIGIN + '/#credits';
  const limit = order.checkout ? LIMITS.day : CREDITS.checkoutStart;
  if (Date.now() - order.created >= limit) return reject();
  const session = order.checkout
    ? await sessions.retrieve(order.checkout)
    : await sessions.create(
        {
          mode: 'payment',
          allowed_payment_method_types: [METHODS.CARD],
          adaptive_pricing: { enabled: false },
          client_reference_id: order.id,
          expires_at: Math.floor(
            (order.created + CREDITS.checkoutLife) / CREDITS.millis,
          ),
          line_items: [
            {
              quantity: 1,
              price_data: {
                currency: CREDITS.currency,
                unit_amount: order.cents,
                product_data: { name: 'Gyblos inference credits' },
              },
            },
          ],
          success_url: back,
          cancel_url: back,
        },
        { idempotencyKey: 'gyblos/' + order.id },
      );
  if (
    !matches(session, order) ||
    session.status !== 'open' ||
    !session.url ||
    new URL(session.url).origin !== CREDITS.cardOrigin ||
    (order.checkout && session.id !== order.checkout)
  )
    return reject(ERRORS.PROVIDER, STATUS.PROVIDER);
  const saved = await bindings.DB.prepare(
    'UPDATE credit_orders SET checkout=? WHERE id=? AND owner=? AND (checkout IS NULL OR checkout=?)',
  )
    .bind(session.id, order.id, order.owner, session.id)
    .run();
  if (!saved.meta.changes) return reject(ERRORS.PROVIDER, STATUS.PROVIDER);
  return { checkoutUrl: session.url };
}
async function accept(bindings: GatewayEnv, order: Order, value: unknown) {
  if (
    !matches(value, order) ||
    !order.checkout ||
    order.checkout !== value.id ||
    value.payment_status !== 'paid' ||
    value.status !== 'complete' ||
    typeof value.payment_intent !== 'string' ||
    !value.payment_intent.startsWith('pi_')
  )
    return false;
  return creditOrder(bindings.DB, order, value.payment_intent);
}
export async function checkCard(
  order: Order,
  bindings: GatewayEnv,
  ports: GatewayPorts,
) {
  if (!order.checkout) return false;
  return accept(
    bindings,
    order,
    await client(bindings, ports).checkout.sessions.retrieve(order.checkout),
  );
}

async function verify(
  request: Request,
  bindings: GatewayEnv,
  ports: GatewayPorts,
) {
  if (!cardEnabled(bindings)) return reject(ERRORS.MISSING, STATUS.MISSING);
  const signature = request.headers.get('stripe-signature');
  if (!signature) return reject();
  const text = await limitedText(request, CREDITS.webhookBytes);
  try {
    return await client(bindings, ports).webhooks.constructEventAsync(
      text,
      signature,
      bindings.STRIPE_WEBHOOK_SECRET,
      undefined,
      Stripe.createSubtleCryptoProvider(),
    );
  } catch {
    return reject();
  }
}
export async function cardWebhook(
  request: Request,
  bindings: GatewayEnv,
  ports: GatewayPorts,
) {
  const event = await verify(request, bindings, ports);
  if (!event.livemode) return reject();
  const value: unknown = event.data.object;
  if (!record(value)) return reject();
  if (
    event.type === STRIPE_EVENTS.failed ||
    event.type === STRIPE_EVENTS.expired
  ) {
    const expired = event.type === STRIPE_EVENTS.expired;
    const now = Date.now();
    backgroundSignal(bindings, ports, async () => {
      if (
        !uuid(value.client_reference_id) ||
        value.payment_status !== 'unpaid' ||
        value.status !== (expired ? 'expired' : 'complete')
      )
        return;
      const order = await findOrder(bindings.DB, value.client_reference_id);
      if (
        order &&
        !order.credited &&
        matches(value, order) &&
        order.checkout === value.id
      )
        await checkoutSignal(
          bindings,
          order.id,
          expired ? ANALYSIS.expired : ANALYSIS.failed,
          now,
        );
    });
  } else if (
    event.type === STRIPE_EVENTS.refund ||
    event.type === STRIPE_EVENTS.dispute
  ) {
    if (
      typeof value.payment_intent === 'string' &&
      value.payment_intent.startsWith('pi_')
    ) {
      await flagPayment(bindings.DB, value.payment_intent);
      reviewSignal(
        bindings,
        ports,
        value.payment_intent,
        event.type === STRIPE_EVENTS.dispute,
      );
    }
  } else if (
    event.type === STRIPE_EVENTS.completed ||
    event.type === STRIPE_EVENTS.paid
  ) {
    if (uuid(value.client_reference_id)) {
      const order = await findOrder(bindings.DB, value.client_reference_id);
      if (order && order.method === METHODS.CARD) {
        if (!order.checkout) return reject(ERRORS.UNAVAILABLE, STATUS.DOWN);
        if (!(await accept(bindings, order, value))) return reject();
      }
    }
  }
  return Response.json({ received: true });
}
