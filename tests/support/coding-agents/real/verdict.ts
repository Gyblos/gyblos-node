import { AGENT_BENCH } from '../bench';
import type { AgentGateway } from '../gateway';
import {
  blamelessQuestions,
  questions,
  refusal,
  refusedQuestions,
  type measureRun,
} from '../measure';
import { REAL_RUN, type RealStop } from './constants';
import type { RealCall } from './provider';

export function realBlocking({
  gateway,
  calls,
  measured,
  stopped,
}: {
  readonly gateway: Pick<AgentGateway, 'requests' | 'outside'>;
  readonly calls: readonly RealCall[];
  readonly measured: ReturnType<typeof measureRun>;
  readonly stopped: RealStop | null;
}): string[] {
  const blameless = blamelessQuestions(gateway, calls);
  const own = refusedQuestions(gateway).filter(
    (request) => !blameless.has(request),
  );
  const cut = questions(gateway).filter(
    (request) =>
      request.status === 200 &&
      !request.closedByTool &&
      !blameless.has(request) &&
      (request.failure !== undefined ||
        calls.some(
          (call) =>
            call.hungUp &&
            call.startedAt >= request.startedAt &&
            call.startedAt <= (request.endedAt ?? Infinity),
        )),
  );
  const { addedPerStepMs, unansweredMs, firstAnswerMs } = measured;
  return [
    ...(calls.length ? [] : ['No question reached the model']),
    ...(own.length && stopped === null
      ? [`Gyblos refused: ${own.map(refusal).join(', ')}`]
      : []),
    ...(cut.length && stopped === null
      ? [`Gyblos cut ${cut.length} answers`]
      : []),
    ...(addedPerStepMs.max >= REAL_RUN.pauseMs
      ? [`Gyblos added ${addedPerStepMs.max} ms to one step`]
      : []),
    ...(unansweredMs >= REAL_RUN.pauseMs
      ? [`Gyblos held a question ${unansweredMs} ms without asking the model`]
      : []),
    ...(firstAnswerMs >= AGENT_BENCH.firstAnswerMs
      ? [`Gyblos added ${firstAnswerMs} ms to the first answer`]
      : []),
  ];
}
