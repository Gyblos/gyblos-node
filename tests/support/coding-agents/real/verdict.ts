import { AGENT_BENCH } from '../bench';
import type { AgentGateway } from '../gateway';
import {
  callsOf,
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
  const own = refusedQuestions(gateway).filter(
    (request) => !callsOf(request, calls).at(-1)?.failed,
  );
  const { addedPerStepMs, unansweredMs, firstAnswerMs } = measured;
  return [
    ...(calls.length ? [] : ['No question reached the model']),
    ...(own.length && stopped === null
      ? [`Gyblos refused: ${own.map(refusal).join(', ')}`]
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
