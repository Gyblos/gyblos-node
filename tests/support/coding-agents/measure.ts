import { ROUTES } from '@gyblos/config';

import { taskOf, type EngineCall } from './engine';
import type { AgentGateway, GatewayRequest } from './gateway';

const GENERATES: readonly string[] = [
  ROUTES.inference,
  '/v1/messages',
  '/v1/responses',
];

const refusal = ({ status, failure = '' }: GatewayRequest) =>
  `${status} ${/"code":"([^"]+)"/.exec(failure)?.[1] ?? failure}`;
const counted = (names: readonly string[]) =>
  Object.fromEntries(
    names.map((name) => [name, names.filter((same) => same === name).length]),
  );
const middle = (values: readonly number[]) =>
  [...values].sort((left, right) => left - right)[
    Math.floor(values.length / 2)
  ] ?? 0;
const spread = (values: readonly number[]) => ({
  median: Math.round(middle(values)),
  max: Math.round(Math.max(0, ...values)),
});

export type TimedCall = Pick<
  EngineCall,
  'task' | 'compaction' | 'startedAt' | 'endedAt'
>;

const MINUTE_MS = 60_000;

function busiestMinute(times: readonly number[]) {
  const busiest = times.map((start) => {
    const minutes = new Map<number, number>();
    for (const time of times) {
      const minute = Math.floor((time - start) / MINUTE_MS);
      minutes.set(minute, (minutes.get(minute) ?? 0) + 1);
    }
    return Math.max(...minutes.values());
  });
  return busiest.length === 0 ? 0 : Math.min(...busiest);
}

export function measureRun(
  gateway: Pick<AgentGateway, 'requests' | 'outside'>,
  engineCalls: readonly TimedCall[],
) {
  const generated = gateway.requests.filter((request) =>
    GENERATES.includes(request.path),
  );
  const refused = generated.filter(
    (request) => request.status !== 200 && !request.closedByTool,
  );
  const tasks = new Map<string, GatewayRequest[]>();
  for (const request of generated) {
    const task = taskOf(request.body) ?? 'unknown';
    tasks.set(task, [...(tasks.get(task) ?? []), request]);
  }
  const added: number[] = [];
  const opening: number[] = [];
  const waits: number[] = [];
  const pauses: number[] = [];
  const held: number[] = [];
  const afterRefusal: number[] = [];
  let retries = 0;
  for (const [task, requests] of tasks) {
    const calls = engineCalls.filter((call) => call.task === task);
    let answered = false;
    for (const [index, request] of requests.entries()) {
      const next = requests[index + 1];
      if (next && refused.includes(request)) retries++;
      if (next && request.endedAt !== undefined)
        waits.push(next.startedAt - request.endedAt);
      if (
        next &&
        request.endedAt !== undefined &&
        (refused.includes(request) || request.closedByTool)
      )
        afterRefusal.push(next.startedAt - request.endedAt);
      const call = calls.find(
        (candidate) =>
          candidate.startedAt >= request.startedAt &&
          candidate.startedAt <= (request.endedAt ?? Infinity),
      );
      if (!call && answered)
        held.push((request.endedAt ?? performance.now()) - request.startedAt);
      if (!call || request.endedAt === undefined) continue;
      const asked = answered ? request : requests[0]!;
      const own =
        request.endedAt -
        asked.startedAt -
        ((call.endedAt ?? call.startedAt) - call.startedAt);
      (answered ? added : opening).push(own);
      answered = true;
    }
    for (const [index, call] of calls.entries()) {
      const next = calls[index + 1];
      if (next) pauses.push(next.startedAt - (call.endedAt ?? call.startedAt));
    }
  }
  return {
    afterFirstAnswerMs: Math.round(
      Math.max(0, ...generated.map((request) => request.endedAt ?? 0)) -
        Math.min(...generated.map((request) => request.endedAt ?? Infinity)),
    ),
    engineCalls: engineCalls.length,
    busiestMinute: busiestMinute(engineCalls.map((call) => call.startedAt)),
    compactions: engineCalls.filter((call) => call.compaction).length,
    largestRequestBytes: Math.max(
      0,
      ...generated.map((request) => Buffer.byteLength(request.body)),
    ),
    requests: generated.length,
    retries,
    closedByTool: generated.filter((request) => request.closedByTool).length,
    refused: counted(refused.map(refusal)),
    firstAnswerMs: spread(opening).max,
    addedPerStepMs: spread(added),
    toolBetweenStepsMs: spread(waits),
    pauseMs: spread(pauses),
    heldMs: spread(held).max,
    afterRefusalMs: spread(afterRefusal).max,
    outside: gateway.outside,
  };
}

export function waitsOfGyblos(
  {
    addedPerStepMs,
    heldMs,
    afterRefusalMs,
  }: Pick<
    ReturnType<typeof measureRun>,
    'addedPerStepMs' | 'heldMs' | 'afterRefusalMs'
  >,
  limitMs: number,
): string[] {
  return [
    ...(addedPerStepMs.max < limitMs
      ? []
      : [`Gyblos added ${addedPerStepMs.max} ms to a step`]),
    ...(heldMs < limitMs
      ? []
      : [`Gyblos held a question ${heldMs} ms and never asked the engine`]),
    ...(afterRefusalMs < limitMs
      ? []
      : [`The tool waited ${afterRefusalMs} ms after a refusal`]),
  ];
}

export const limitNotTested = (
  {
    busiestMinute: busiest,
    addedPerStepMs,
  }: Pick<ReturnType<typeof measureRun>, 'busiestMinute' | 'addedPerStepMs'>,
  perMinute: number,
) =>
  busiest > perMinute
    ? undefined
    : `NOT TESTED: a slow machine or a limit, ${busiest} questions in the busiest minute and up to ${addedPerStepMs.max} ms added to a step, so this run does not show that a limit of ${perMinute} a minute is gone`;
