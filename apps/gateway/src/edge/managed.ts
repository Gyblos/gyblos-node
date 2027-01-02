import { BUYER_API } from '@gyblos/protocol/buyer-api';
import { PUBLIC_RECORD_LIMITS } from '@gyblos/protocol/constants';
import { PAYMENT_SESSION } from '@gyblos/protocol/payment-session';

import {
  COMMANDS,
  COMPLETION_PREFIX,
  ERRORS,
  LIMITS,
  MANAGED_TRANSPORT,
  PROVIDERS,
  STATUS,
} from '../constants';
import { limitedText, parseJson, record, type Chat } from '../contract';
import { validateManagedChat } from '../managed-chat';
import { approvalFor } from '../managed-pricing';
import type { Scope } from './auth';
import {
  hold,
  markReview,
  operationId,
  resolveHold,
  type Evidence,
} from './holds';
import { problem, reject } from './http';
import { managedQuote, type ManagedQuote, type ManagedRoute } from './pool';
import { choiceSignal } from './signals';
import type { Entry } from './store';
import type { GatewayPorts, Principal } from './types';

function safeFrame(frame: Record<string, unknown>, model: string) {
  const { id, object, created, choices, usage, system_fingerprint } = frame;
  return { id, object, created, model, choices, usage, system_fingerprint };
}
export function evidenceFor(
  frame: Record<string, unknown>,
  route: ManagedRoute,
  output: number,
  requestId: string,
) {
  const evidence = approvalFor(frame, route.price, output);
  if (route.transport === MANAGED_TRANSPORT.NATIVE) return evidence;
  const { batchId, lineId } = frame;
  if (
    typeof batchId !== 'string' ||
    batchId.length !==
      PAYMENT_SESSION.requestIdBytes *
        PUBLIC_RECORD_LIMITS.hexCharactersPerByte ||
    !/^[a-f0-9]+$/.test(batchId) ||
    lineId !== requestId ||
    frame.id !== COMPLETION_PREFIX + requestId ||
    frame.model !== route.price.model
  )
    throw Error(ERRORS.REVIEW);
  return { ...evidence, batchId };
}
function unsent(value: unknown) {
  return (
    record(value) &&
    record(value.error) &&
    (value.error[BUYER_API.NEVER_SENT_FIELD] === true ||
      value.error[BUYER_API.UNCHARGED_FIELD] === true)
  );
}
function rejected(status: number) {
  if (status === STATUS.BAD || status === STATUS.UNPROCESSABLE)
    return problem(ERRORS.BAD, status);
  if (status === STATUS.BUSY) return problem(ERRORS.RATE, status);
  return problem(ERRORS.UNAVAILABLE, STATUS.DOWN);
}
interface ActiveCall {
  route: ManagedRoute;
  entry: Entry;
}
function approval(
  frame: Record<string, unknown>,
  { route, entry }: ActiveCall,
  quote: ManagedQuote,
) {
  const merchant = route.transport === MANAGED_TRANSPORT.HTTPS;
  if (
    merchant &&
    (frame.id !== COMPLETION_PREFIX + entry.id ||
      frame.model !== route.price.model)
  )
    throw Error(ERRORS.REVIEW);
  const row = frame[BUYER_API.PAYMENT_FIELD];
  if (row === undefined && frame.usage == null) return undefined;
  if (!record(row) || typeof row.maxAtomic !== 'string')
    throw Error(ERRORS.REVIEW);
  const evidence = evidenceFor(frame, route, quote.output, entry.id);
  if (
    merchant
      ? frame.seller !== route.seller || row.maxAtomic !== quote.maxAtomic
      : BigInt(row.maxAtomic) > BigInt(quote.maxAtomic)
  )
    throw Error(ERRORS.REVIEW);
  return evidence;
}
function sellerChat(
  { price }: ManagedRoute,
  output: number,
  input: Chat,
  implicitLimit: boolean,
) {
  return {
    ...input,
    model: price.model,
    ...(implicitLimit ? { max_tokens: output } : {}),
  };
}
function purchase(
  { entry, route }: ActiveCall,
  { prices, maxAtomic, output }: ManagedQuote,
  input: Chat,
  implicitLimit: boolean,
) {
  return {
    requestId: entry.id,
    seller: route.seller,
    prices,
    maxAtomic,
    chat: sellerChat(route, output, input, implicitLimit),
  };
}
function limitSize(
  { routes, output }: ManagedQuote,
  input: Chat,
  implicitLimit: boolean,
) {
  const longest = routes.reduce((known, route) =>
    route.price.model.length > known.price.model.length ? route : known,
  );
  const chat = JSON.stringify(
    sellerChat(longest, output, input, implicitLimit),
  );
  if (new TextEncoder().encode(chat).length > LIMITS.body)
    reject(ERRORS.TOO_LARGE, STATUS.SIZE);
}
export async function managedPlan(
  context: Scope,
  actor: Principal,
  ports: GatewayPorts,
  input: Chat,
  signal: AbortSignal,
  implicitLimit: boolean,
) {
  const body = context.req.raw;
  const db = context.env.DB;
  const quote = await managedQuote(
    context.env,
    actor,
    input,
    body,
    implicitLimit,
  );
  validateManagedChat(input);
  limitSize(quote, input, implicitLimit);
  const operation = await operationId(body, actor);
  let active: ActiveCall | undefined;
  let result: Evidence | undefined;
  async function admit(entry: Entry) {
    const route = await hold(db, actor, entry, operation, quote);
    if (route instanceof Response) return route;
    active = { entry, route };
    choiceSignal(
      context.env,
      ports,
      entry.id,
      route !== quote.routes[0],
      entry.started,
    );
    return undefined;
  }
  async function dispatch() {
    if (!active) throw Error(ERRORS.REVIEW);
    const { entry, route } = active;
    if (signal.aborted) {
      await resolveHold(db, entry, null);
      active = undefined;
      return problem(ERRORS.UNAVAILABLE, STATUS.TIMEOUT);
    }
    const reply = await ports.bridge(
      route.account,
      COMMANDS.CHAT,
      purchase(active, quote, input, implicitLimit),
      signal,
    );
    if (reply.status === STATUS.OK) return reply;
    const detail = parseJson(await limitedText(reply, LIMITS.console));
    if (unsent(detail)) {
      await resolveHold(db, entry, null);
      active = undefined;
      return rejected(reply.status);
    }
    if (!body.signal.aborted) await uncertain();
    return problem(ERRORS.REVIEW, STATUS.PROVIDER);
  }
  function filter(frame: Record<string, unknown>) {
    if (!active || result) throw Error(ERRORS.UPSTREAM);
    result = approval(frame, active, quote);
    return safeFrame(frame, input.model);
  }
  async function capture() {
    if (!active || !result) throw Error(ERRORS.REVIEW);
    await resolveHold(db, active.entry, result);
    active = undefined;
  }
  async function uncertain() {
    if (active) await markReview(db, active.entry);
    active = undefined;
  }
  return {
    provider: PROVIDERS.MANAGED,
    admit,
    send: dispatch,
    payment: { filter, capture, uncertain },
  };
}
export type ManagedPayment = Awaited<ReturnType<typeof managedPlan>>['payment'];
