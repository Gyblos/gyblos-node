import { FREE_EXECUTION_CODES } from '@gyblos/protocol/constants';
import type { D1Database } from '@gyblos/worker/d1';

import {
  BUS,
  COMMANDS,
  ERRORS,
  FUNDING,
  JSON_TYPE,
  LIMITS,
  MANAGED_POLICY,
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
  selectModel,
  type Chat,
} from '../contract';
import { StreamMeter, usage, type Counts } from '../usage';
import type { Scope } from './auth';
import {
  bufferedStream,
  clientFailure,
  clientInput,
  type ClientOutput,
} from './clients';
import { duplicateRequest, operationId } from './holds';
import { problem, reject } from './http';
import { managedPlan, type ManagedPayment } from './managed';
import type { Observation } from './observation';
import { promotionChat } from './promotions';
import { openSecret, providerRequest } from './providers';
import { sharedChat } from './shared';
import { byokRequest, finish, requestSlot, type Entry } from './store';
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
      return problem(internal ? ERRORS.CREDIT : ERRORS.PROVIDER, status);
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
    if ('shared' in account) {
      const promotion = promotionChat(
        context.env,
        ports,
        account.id,
        chat,
        signal,
      );
      return {
        provider,
        model,
        funding: promotion ? FUNDING.WELCOME : FUNDING.FREE,
        send: promotion ?? sharedChat(context.env, ports, chat, signal),
      };
    }
    if (!('secret' in account)) return reject(ERRORS.MODEL, STATUS.MISSING);
    return {
      provider,
      model,
      funding: null,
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
    funding: FUNDING.EXTERNAL,
    operation: context.req.raw.headers.has(MANAGED_POLICY.idempotency)
      ? await operationId(context.req.raw, actor)
      : null,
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
function streamCancellation(
  reader: ReadableStreamDefaultReader<Uint8Array>,
  settle: (status: Outcome) => Promise<void>,
  caller: Scope,
) {
  const signal = caller.req.raw.signal;
  let output: ReadableStreamDefaultController<Uint8Array>;
  async function cancel() {
    await Promise.all([
      settle(RESULT.CANCELLED),
      reader.cancel().catch(() => {}),
    ]);
  }
  function disconnect() {
    output.error(Error(ERRORS.UPSTREAM));
    const task = cancel();
    try {
      caller.executionCtx.waitUntil(task);
    } catch {
      return task;
    }
  }
  return {
    start(out: ReadableStreamDefaultController<Uint8Array>) {
      output = out;
      if (signal.aborted) void disconnect();
      else signal.addEventListener('abort', disconnect, { once: true });
    },
    detach: () => signal.removeEventListener('abort', disconnect),
    cancel,
  };
}
function streamDecoder(meter: StreamMeter, payment?: ManagedPayment) {
  const decoder = new TextDecoder('utf-8', { fatal: true });
  const encoder = new TextEncoder();
  let remaining: number = payment ? BUS.approvedBytes : LIMITS.answer;
  let visibleBytes: number = LIMITS.answer;
  return (done: boolean, value?: Uint8Array) => {
    remaining -= value?.byteLength ?? 0;
    if (remaining < 0) throw Error(ERRORS.TOO_LARGE);
    const safe = meter.add(
      done ? decoder.decode() + '\n' : decoder.decode(value, { stream: true }),
      payment?.filter,
    );
    const bytes = safe ? encoder.encode(safe) : undefined;
    visibleBytes -= bytes?.byteLength ?? 0;
    if (payment && visibleBytes < 0) throw Error(ERRORS.TOO_LARGE);
    return bytes;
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
  caller: Scope,
  entry: Entry,
  body: ReadableStream<Uint8Array>,
  payment: ManagedPayment | undefined,
  observation: Observation,
  adapter?: ClientOutput['stream'],
) {
  const complete = completion(caller.env.DB, entry, observation, true);
  const reader = body.getReader();
  const meter = new StreamMeter(observation?.clock);
  const decode = streamDecoder(meter, payment);
  let firstToken: number | null = null;
  let capture: Promise<void> | undefined;
  let ended = false;
  const cancellation = streamCancellation(reader, settle, caller);
  async function settle(status: Outcome) {
    if (ended) return;
    ended = true;
    cancellation.detach();
    if (status !== RESULT.OK && payment) {
      if (capture) await capture.catch(payment.uncertain).catch(() => {});
      else await payment.uncertain().catch(() => {});
    }
    await complete(status, STATUS.OK, meter.tokens, firstToken);
  }
  const stream = new ReadableStream<Uint8Array>({
    start: cancellation.start,
    cancel: cancellation.cancel,
    async pull(out) {
      try {
        while (!ended) {
          const { done, value } = await reader.read();
          if (ended) return;
          const bytes = decode(done, value);
          if (meter.visible)
            firstToken ??= Math.max(0, Date.now() - entry.started);
          if (meter.done) {
            capture = payment?.capture();
            await capture;
            if (ended) return;
          }
          const output = bytes && adapter ? adapter.transform(bytes) : bytes;
          if (meter.done && !adapter?.failed) await settle(RESULT.OK);
          if (output) out.enqueue(output);
          if (adapter?.failed) throw Error(ERRORS.UPSTREAM);
          if (meter.done) {
            out.close();
            await reader.cancel().catch(() => {});
            return;
          }
          if (done || meter.failed) throw Error(ERRORS.UPSTREAM);
          if (output) return;
        }
      } catch {
        if (ended) return;
        await Promise.all([
          reader.cancel().catch(() => {}),
          settle(RESULT.INTERRUPTED),
        ]);
        if (out.desiredSize !== null) {
          const error = adapter ? adapter.flush() : streamError();
          if (error) out.enqueue(error);
          out.close();
        }
      }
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
async function buffered(
  response: Response,
  observation: Observation,
  payment?: ManagedPayment,
  client?: ClientOutput,
) {
  const text = await limitedText(
    response,
    payment ? BUS.approvedBytes : LIMITS.answer,
  );
  const value = parseJson(text);
  if (!record(value) || value.error || !Array.isArray(value.choices))
    throw Error(ERRORS.UPSTREAM);
  const safe = payment ? payment.filter(value) : value;
  const tokens = usage(safe);
  await payment?.capture();
  observation?.clock.observe({ usage: safe.usage });
  try {
    if (client?.stream)
      return { body: bufferedStream(safe, client.stream), tokens };
    const body = client
      ? JSON.stringify(client.reply(safe))
      : payment
        ? JSON.stringify(safe)
        : text;
    if (new TextEncoder().encode(body).byteLength > LIMITS.answer)
      throw Error(ERRORS.TOO_LARGE);
    return { body, tokens };
  } catch {
    return { body: null, tokens };
  }
}
async function admit(
  db: D1Database,
  actor: Principal,
  entry: Entry,
  destination: Awaited<ReturnType<typeof route>>,
) {
  if (destination.provider === PROVIDERS.MANAGED)
    return destination.admit(entry);
  const operation = 'operation' in destination ? destination.operation : null;
  const slot = requestSlot(
    db,
    actor,
    entry,
    destination.provider,
    destination.model,
    operation,
    destination.funding,
  );
  const [inserted, current] = operation
    ? await db.batch([slot, byokRequest(db, actor, operation)])
    : [await slot.run()];
  if (inserted?.meta.changes) return undefined;
  const original = current?.results?.[0]?.id;
  if (typeof original === 'string') return duplicateRequest(original);
  return reject(ERRORS.RATE, STATUS.BUSY);
}
export async function chat(
  context: Scope,
  actor: Principal,
  ports: GatewayPorts,
  observation: Observation,
) {
  const { input, implicitLimit, signal, client } = await clientInput(context);
  observation?.requested(input.model);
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
  const payment = 'payment' in destination ? destination.payment : undefined;
  async function fail(
    reply: Response,
    sent = true,
    tokens: Counts | null = null,
  ) {
    const response = await clientFailure(
      context.req.path,
      reply,
      sent && (!payment || reply.status === STATUS.PROVIDER),
    );
    await complete(
      signal.aborted ? RESULT.CANCELLED : RESULT.ERROR,
      response.status,
      tokens,
    );
    if (!response.headers.has('x-request-id'))
      response.headers.set('x-request-id', entry.id);
    return response;
  }
  const denied = await admit(db, actor, entry, destination);
  if (denied)
    return denied.status === STATUS.CONFLICT
      ? clientFailure(context.req.path, denied)
      : fail(denied, false);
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
      return relay(
        context,
        entry,
        response.body,
        payment,
        observation,
        client?.stream,
      );
    const { body, tokens } = await buffered(
      response,
      observation,
      payment,
      client,
    );
    if (body === null)
      return fail(failure(STATUS.PROVIDER, internal), true, tokens);
    await complete(RESULT.OK, STATUS.OK, tokens);
    return new Response(body, { headers: metadata(entry, !!client?.stream) });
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
