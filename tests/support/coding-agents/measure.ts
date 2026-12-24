import { ROUTES } from '@gyblos/config';

import { taskOf, type EngineCall } from './engine';
import type { AgentGateway, GatewayRequest } from './gateway';

type Seen = Pick<AgentGateway, 'requests' | 'outside'>;

const GENERATES: readonly string[] = [
  ROUTES.inference,
  '/v1/messages',
  '/v1/responses',
];

export const refusal = ({ status, failure = '' }: GatewayRequest) =>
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

const questions = ({ requests }: Seen) =>
  requests.filter((request) => GENERATES.includes(request.path));
export const refusedQuestions = (gateway: Seen) =>
  questions(gateway).filter(
    (request) => request.status !== 200 && !request.closedByTool,
  );
export const callsOf = <Call extends EngineCall>(
  request: GatewayRequest,
  calls: readonly Call[],
) =>
  calls.filter(
    (call) =>
      call.startedAt >= request.startedAt &&
      call.startedAt <= (request.endedAt ?? Infinity),
  );

export function measureRun(gateway: Seen, engineCalls: readonly EngineCall[]) {
  const generated = questions(gateway);
  const refused = refusedQuestions(gateway);
  const tasks = new Map<string, GatewayRequest[]>();
  for (const request of generated) {
    const task = taskOf(request.body) ?? 'unknown';
    tasks.set(task, [...(tasks.get(task) ?? []), request]);
  }
  const added: number[] = [];
  const opening: number[] = [];
  const waits: number[] = [];
  const pauses: number[] = [];
  const unanswered: number[] = [];
  let retries = 0;
  for (const [task, requests] of tasks) {
    const calls = engineCalls.filter((call) => call.task === task);
    let answered = false;
    for (const [index, request] of requests.entries()) {
      const next = requests[index + 1];
      if (next && refused.includes(request)) retries++;
      if (next && request.endedAt !== undefined)
        waits.push(next.startedAt - request.endedAt);
      const [call] = callsOf(request, calls);
      if (!call && answered)
        unanswered.push(
          (request.endedAt ?? performance.now()) - request.startedAt,
        );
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
    unansweredMs: spread(unanswered).max,
    addedPerStepMs: spread(added),
    toolBetweenStepsMs: spread(waits),
    pauseMs: spread(pauses),
    outside: gateway.outside,
  };
}
