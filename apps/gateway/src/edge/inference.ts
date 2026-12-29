import { FREE_EXECUTION_CODES } from '@gyblos/protocol/constants';
import type { D1Database } from '@gyblos/worker/d1';

import {
  BUS,
  COMMANDS,
  ERRORS,
  JSON_TYPE,
  LIMITS,
  PROVIDERS,
  RESULT,
  SSE,
  STATUS,
  type Outcome,
} from '../constants';
import {
  limitedText,
  parseJson,
  record,
  safeChat,
  selectModel,
  type Chat,
} from '../contract';
import { StreamMeter, usage, type Counts } from '../usage';
import type { Scope } from './auth';
import { payload, problem, reject } from './http';
import { managedPlan, type ManagedPayment } from './managed';
import type { Observation } from './observation';
import { openSecret, providerRequest } from './providers';
import { finish, requestSlot, type Entry } from './store';
import type { GatewayPorts, Principal } from './types';

function failure(status: number, internal: boolean) {
  switch (status) {
    case STATUS.AUTH:
      return internal
        ? problem(ERRORS.LOGIN, STATUS.DOWN)
        : problem(ERRORS.PROVIDER, STATUS.PROVIDER);
    case STATUS.BAD:
    case STATUS.UNPROCESSABLE:
      return problem(ERRORS.BAD, status);
    case STATUS.MISSING:
      return problem(ERRORS.MODEL, status);
    case STATUS.BUSY:
      return problem(internal ? ERRORS.RATE : ERRORS.PROVIDER_RATE, status);
    case STATUS.FUNDS:
      return problem(ERRORS.PROVIDER, status);
    case STATUS.TIMEOUT:
      return problem(ERRORS.UNAVAILABLE, status);
    default:
      return problem(
        internal ? ERRORS.UNAVAILABLE : ERRORS.PROVIDER,
        internal ? STATUS.DOWN : STATUS.PROVIDER,
      );
  }
}
async function refusal(reply: Response, internal: boolean) {
  if (internal && reply.status === STATUS.DOWN) {
    const detail = parseJson(await limitedText(reply, LIMITS.console));
    const code =
      record(detail) && record(detail.error) ? detail.error.code : undefined;
    if (
      code === FREE_EXECUTION_CODES.DAILY_CAP ||
      code === FREE_EXECUTION_CODES.BUYER_CAP
    )
      return problem(ERRORS.SELLER_LIMIT, STATUS.BUSY);
  } else {
    await reply.body?.cancel().catch(() => {});
  }
  return failure(reply.status, internal);
}
async function route(
  context: Scope,
  actor: Principal,
  ports: GatewayPorts,
  chat: Chat,
  signal: AbortSignal,
  implicitLimit: boolean,
) {
  const { provider, model } = selectModel(chat.model);
  if (provider === PROVIDERS.GYBLOS) {
    const { account } = actor;
    if (!('secret' in account)) return reject(ERRORS.MODEL, STATUS.MISSING);
    return {
      provider,
      model,
      send: () => ports.bridge(account, COMMANDS.CHAT, chat, signal),
    };
  }
  if (provider === PROVIDERS.MANAGED)
    return managedPlan(context, actor, ports, chat, signal, implicitLimit);
  if (!actor.external) return reject(ERRORS.DENIED, STATUS.FORBIDDEN);
  const { results } = await context.env.DB.prepare(
    'SELECT secret FROM connections WHERE owner=? AND provider=? AND model=?',
  )
    .bind(actor.owner, provider, model)
    .all();
  const sealed = results[0]?.secret;
  if (typeof sealed !== 'string') return reject(ERRORS.MODEL, STATUS.MISSING);
  const secret = await openSecret(
    context.env.BYOK_MASTER,
    actor.owner,
    provider,
    sealed,
  );
  return {
    provider,
    model,
    send: () =>
      ports.upstream(
        providerRequest(provider, secret, { ...chat, model }, signal),
      ),
  };
}
function metadata(entry: Entry, stream = false) {
  return {
    'content-type': stream ? SSE : JSON_TYPE,
    'x-request-id': entry.id,
    'cache-control': 'no-store',
  };
}
function completion(
  db: D1Database,
  entry: Entry,
  observation: Observation,
  requestedStream: boolean,
) {
  return async (
    status: Outcome,
    code: number,
    tokens: Counts | null,
    firstToken?: number | null,
  ) => {
    const finalized = await finish(
      db,
      entry,
      status,
      code,
      tokens,
      firstToken,
    ).catch(() => false);
    if (observation?.admitted)
      observation.finish(
        entry.id,
        status,
        tokens,
        firstToken !== undefined ||
          (status === RESULT.CANCELLED && requestedStream),
        finalized,
      );
  };
}
function relay(
  complete: ReturnType<typeof completion>,
  entry: Entry,
  body: ReadableStream<Uint8Array>,
  payment?: ManagedPayment,
  observation?: Observation,
) {
  const reader = body.getReader();
  const meter = new StreamMeter(observation?.clock);
  const decoder = new TextDecoder('utf-8', { fatal: true });
  const encoder = new TextEncoder();
  let remaining: number = payment ? BUS.approvedBytes : LIMITS.answer;
  let visibleBytes: number = LIMITS.answer;
  let firstToken: number | null = null;
  let ended = false;
  async function settle(status: Outcome) {
    if (ended) return;
    ended = true;
    if (status !== RESULT.OK) await payment?.uncertain().catch(() => {});
    await complete(status, STATUS.OK, meter.tokens, firstToken);
  }
  const stream = new ReadableStream<Uint8Array>({
    async pull(out) {
      try {
        while (!ended) {
          const { done, value } = await reader.read();
          if (ended) return;
          remaining -= value?.byteLength ?? 0;
          if (remaining < 0) throw Error(ERRORS.TOO_LARGE);
          const safe = meter.add(
            done
              ? decoder.decode() + '\n'
              : decoder.decode(value, { stream: true }),
            payment?.filter,
          );
          const bytes = safe ? encoder.encode(safe) : undefined;
          visibleBytes -= bytes?.byteLength ?? 0;
          if (payment && visibleBytes < 0) throw Error(ERRORS.TOO_LARGE);
          if (meter.visible)
            firstToken ??= Math.max(0, Date.now() - entry.started);
          if (meter.done) {
            await payment?.capture();
            await settle(RESULT.OK);
          }
          if (bytes) out.enqueue(bytes);
          if (meter.done) {
            out.close();
            await reader.cancel().catch(() => {});
            return;
          }
          if (done || meter.failed) throw Error(ERRORS.UPSTREAM);
          if (safe) return;
        }
      } catch {
        if (ended) return;
        await Promise.all([
          reader.cancel().catch(() => {}),
          settle(RESULT.INTERRUPTED),
        ]);
        if (out.desiredSize !== null) {
          out.enqueue(streamError());
          out.close();
        }
      }
    },
    async cancel() {
      await Promise.all([
        settle(RESULT.CANCELLED),
        reader.cancel().catch(() => {}),
      ]);
    },
  });
  return new Response(stream, { headers: metadata(entry, true) });
}
function streamError() {
  return new TextEncoder().encode(
    'data: ' +
      JSON.stringify({
        error: { code: ERRORS.UPSTREAM, message: ERRORS.UPSTREAM },
      }) +
      '\n\n',
  );
}
function filtered(value: Record<string, unknown>, payment: ManagedPayment) {
  const outgoing = JSON.stringify(payment.filter(value));
  if (new TextEncoder().encode(outgoing).byteLength > LIMITS.answer)
    throw Error(ERRORS.TOO_LARGE);
  return outgoing;
}
async function admit(
  db: D1Database,
  actor: Principal,
  entry: Entry,
  destination: Awaited<ReturnType<typeof route>>,
) {
  if (destination.provider === PROVIDERS.MANAGED)
    return destination.admit(entry);
  const slot = requestSlot(
    db,
    actor,
    entry,
    destination.provider,
    destination.model,
  );
  if (!(await slot.run()).meta.changes) return reject(ERRORS.RATE, STATUS.BUSY);
  return undefined;
}
export async function chat(
  context: Scope,
  actor: Principal,
  ports: GatewayPorts,
  observation?: Observation,
) {
  const raw = await payload(context.req.raw, LIMITS.body);
  const input = safeChat(raw);
  observation?.requested(input.model);
  const implicitLimit =
    raw.max_tokens === undefined && raw.max_completion_tokens === undefined;
  const signal = AbortSignal.any([
    context.req.raw.signal,
    AbortSignal.timeout(LIMITS.cliTimeout),
  ]);
  const destination = await route(
    context,
    actor,
    ports,
    input,
    signal,
    implicitLimit,
  );
  const db = context.env.DB;
  const entry = {
    id: crypto.randomUUID(),
    owner: actor.owner,
    started: Date.now(),
  };
  const complete = completion(db, entry, observation, !!input.stream);
  const internal = destination.provider === PROVIDERS.GYBLOS;
  const payment =
    destination.provider === PROVIDERS.MANAGED
      ? destination.payment
      : undefined;
  async function fail(response: Response) {
    const outcome = signal.aborted ? RESULT.CANCELLED : RESULT.ERROR;
    await complete(outcome, response.status, null);
    if (!response.headers.has('x-request-id'))
      response.headers.set('x-request-id', entry.id);
    return response;
  }
  const denied = await admit(db, actor, entry, destination);
  if (denied) return denied.status === STATUS.CONFLICT ? denied : fail(denied);
  if (observation) observation.admitted = true;
  try {
    const response = await destination.send();
    if (!response.ok)
      return await fail(payment ? response : await refusal(response, internal));
    if (
      response.headers.get('content-type')?.startsWith(SSE) &&
      response.body &&
      input.stream
    )
      return relay(complete, entry, response.body, payment, observation);
    const text = await limitedText(
      response,
      payment ? BUS.approvedBytes : LIMITS.answer,
    );
    const value = parseJson(text);
    if (!record(value) || value.error || !Array.isArray(value.choices)) {
      if (payment) throw Error(ERRORS.REVIEW);
      return await fail(failure(STATUS.PROVIDER, internal));
    }
    const outgoing = payment ? filtered(value, payment) : text;
    await payment?.capture();
    const counts = usage(value);
    observation?.clock.observe({ usage: value.usage });
    await complete(RESULT.OK, STATUS.OK, counts);
    return new Response(outgoing, { headers: metadata(entry) });
  } catch {
    if (payment) {
      await payment.uncertain().catch(() => {});
      return fail(problem(ERRORS.REVIEW, STATUS.PROVIDER));
    }
    return fail(
      failure(signal.aborted ? STATUS.TIMEOUT : STATUS.PROVIDER, internal),
    );
  }
}
