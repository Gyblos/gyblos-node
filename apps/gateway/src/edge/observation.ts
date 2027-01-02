import type { D1Database } from '@gyblos/worker/d1';

import { OBSERVATION, RESULT, type Outcome } from '../constants';
import { OutputClock, type Counts } from '../usage';
import { clientFailure } from './clients';
import { responseError } from './http';
import { refusalSignal } from './signals';
import { finish, day as utcDay, type Entry } from './store';
import type { GatewayEnv, GatewayPorts, Principal } from './types';

type Hooks = NonNullable<GatewayPorts['metrics']>;
function elapsed(hooks: Hooks, start: number) {
  try {
    const time = Math.round(hooks.now() - start);
    return Number.isSafeInteger(time) && time >= 0 ? time : null;
  } catch {
    return null;
  }
}
function writer(hooks: Hooks) {
  return (write: () => Promise<unknown>) => {
    const task = Promise.resolve()
      .then(write)
      .catch(() => undefined);
    try {
      hooks.waitUntil(task);
    } catch {
      return;
    }
  };
}
export function beginObservation(bindings: GatewayEnv, ports: GatewayPorts) {
  const hooks = ports.metrics;
  if (!hooks || bindings.INFERENCE_METRICS !== OBSERVATION.enabled)
    return undefined;
  try {
    const start = hooks.arrived ?? hooks.now();
    const since = () => elapsed(hooks, start);
    const clock = new OutputClock(since);
    const db = bindings.DB;
    let model: string | undefined;
    const background = writer(hooks);
    return {
      clock,
      admitted: false,
      requested(value: string) {
        model = value;
      },
      access(
        actor: Principal,
        kind: typeof OBSERVATION.models | typeof OBSERVATION.refusal,
        code: number,
      ) {
        if (kind === OBSERVATION.refusal)
          refusalSignal(bindings, ports, actor, code, model);
        background(() =>
          db
            .prepare(
              `INSERT INTO inference_access (owner,day,kind,code,total) VALUES (?,?,?,?,1)
 ON CONFLICT(owner,day,kind,code) DO UPDATE SET total=total+1`,
            )
            .bind(actor.owner, utcDay(Date.now()), kind, code)
            .run(),
        );
      },
      finish(
        id: string,
        outcome: Outcome,
        tokens: Counts | null,
        streamed: boolean,
        finalized: boolean,
      ) {
        const duration = since();
        background(() => {
          const { first, text, reasoning, tool, tps, cached, reasoningTokens } =
            clock.values(tokens);
          const speed =
            tps === null ? null : Math.round(tps * OBSERVATION.scale);
          return db
            .prepare(
              `INSERT INTO inference_timings (id,version,streamed,duration,first_output,first_text,first_reasoning,first_tool,milli_tps,cached,reasoning_tokens,finalized,outcome)
 VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?) ON CONFLICT(id) DO NOTHING`,
            )
            .bind(
              id,
              OBSERVATION.version,
              Number(streamed),
              duration,
              first,
              text,
              reasoning,
              tool,
              Number.isSafeInteger(speed) ? speed : null,
              cached,
              reasoningTokens,
              Number(finalized),
              outcome,
            )
            .run();
        });
      },
    };
  } catch {
    return undefined;
  }
}
export type Observation = ReturnType<typeof beginObservation>;
export async function observed(
  observation: Observation,
  actor: Principal,
  models: boolean,
  path: string,
  run: () => Promise<Response>,
) {
  if (!observation) return run();
  const response = await run().catch((error: unknown) =>
    clientFailure(path, responseError(error)),
  );
  if (models || !observation.admitted)
    observation.access(
      actor,
      models ? OBSERVATION.models : OBSERVATION.refusal,
      response.status,
    );
  return response;
}

export function completion(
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
