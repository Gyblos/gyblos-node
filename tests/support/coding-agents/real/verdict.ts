import { AGENT_BENCH } from '../bench';
import type { AgentGateway, GatewayRequest } from '../gateway';
import {
  blamelessQuestions,
  conversationFull,
  questions,
  refusal,
  refusedQuestions,
  type measureRun,
} from '../measure';
import { REAL_RUN, type RealStop } from './constants';
import type { RealCall } from './provider';
import { asksOneTool, gotSeveralTools } from './situations';

export function realBlocking({
  gateway,
  calls,
  measured,
  stopped,
  waitMs = 0,
}: {
  readonly gateway: Pick<AgentGateway, 'requests' | 'outside'>;
  readonly calls: readonly RealCall[];
  readonly measured: ReturnType<typeof measureRun>;
  readonly stopped: RealStop | null;
  readonly waitMs?: number;
}): string[] {
  const blameless = blamelessQuestions(gateway, calls);
  const compacted = (request: GatewayRequest) =>
    conversationFull(request) &&
    calls.some(
      (call) => call.compaction && call.startedAt >= request.startedAt,
    );
  const own = refusedQuestions(gateway).filter(
    (request) => !blameless.has(request) && !compacted(request),
  );
  const several = questions(gateway).some(gotSeveralTools);
  const cut = questions(gateway).filter(
    (request) =>
      request.status === 200 &&
      !request.closedByTool &&
      !blameless.has(request) &&
      (request.failure !== undefined ||
        calls.some(
          (call) =>
            call.hungUp &&
            !(asksOneTool(request) && (call.tools ?? 0) > 1) &&
            call.startedAt >= request.startedAt &&
            call.startedAt <= (request.endedAt ?? Infinity),
        )),
  );
  const { addedPerStepMs, heldMs, firstAnswerMs } = measured;
  const pauseMs = REAL_RUN.pauseMs + waitMs;
  return [
    ...(calls.length || stopped !== null
      ? []
      : ['No question reached the model']),
    ...(several
      ? ['Gyblos gave several tool calls to a question that asked for one']
      : []),
    ...(own.length && stopped === null
      ? [`Gyblos refused: ${own.map(refusal).join(', ')}`]
      : []),
    ...(cut.length && stopped === null
      ? [`Gyblos cut ${cut.length} answers`]
      : []),
    ...(addedPerStepMs.max >= pauseMs
      ? [`Gyblos added ${addedPerStepMs.max} ms to one step`]
      : []),
    ...(heldMs >= pauseMs
      ? [`Gyblos held a question ${heldMs} ms without asking the model`]
      : []),
    ...(firstAnswerMs >= AGENT_BENCH.firstAnswerMs
      ? [`Gyblos added ${firstAnswerMs} ms to the first answer`]
      : []),
  ];
}
