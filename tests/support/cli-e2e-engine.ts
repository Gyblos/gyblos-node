import { OPENAI_LOCAL_READINESS } from '@gyblos/engine-openai/constants';

export interface EngineRequest {
  readonly url: string;
  readonly body: string;
}

function lastUserContent(body: string): unknown {
  const parsed: unknown = JSON.parse(body);
  if (typeof parsed !== 'object' || parsed === null || !('messages' in parsed))
    return undefined;
  const messages: unknown = parsed.messages;
  if (!Array.isArray(messages)) return undefined;
  const last: unknown = messages.at(-1);
  if (typeof last !== 'object' || last === null || !('content' in last))
    return undefined;
  return last.content;
}

function generatedFor(seen: readonly EngineRequest[]) {
  return seen
    .filter((request) => request.url === '/v1/chat/completions')
    .map((request) => lastUserContent(request.body));
}

export function questionRequests(
  seen: readonly EngineRequest[],
  question: string,
): number {
  return generatedFor(seen).filter((content) => content === question).length;
}

export function engineWarmups(seen: readonly EngineRequest[]): number {
  return questionRequests(seen, OPENAI_LOCAL_READINESS.prompt);
}

export function engineQuestions(seen: readonly EngineRequest[]): number {
  return generatedFor(seen).length - engineWarmups(seen);
}
