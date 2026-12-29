import {
  chatTurn,
  type ChatTurnOptions,
  type ChatTurnResult,
} from '@gyblos/buyer/chat-cli-turn';
import { CHAT_TURN_STATUSES } from '@gyblos/buyer/constants';
import type { HomeEnvironment } from '@gyblos/config/home';
import { clientSummarySink } from '@gyblos/runtime/client-summary';
import { createLocalMeter } from '@gyblos/sdk-analytics/client';

import type { interruptibleTurn } from './buyer-chat-stop';

export function cliAnalytics(environment: HomeEnvironment) {
  const options = clientSummarySink(environment);
  return options && createLocalMeter(options);
}

export interface TurnClient {
  request: typeof fetch;
  turn?: (options: ChatTurnOptions) => Promise<ChatTurnResult>;
  analytics?: ReturnType<typeof cliAnalytics>;
  json?: boolean;
}
export function measuredTurn(
  options: TurnClient,
  turn: ReturnType<typeof interruptibleTurn>,
  input: ChatTurnOptions,
) {
  const run = (value: ChatTurnOptions) =>
    options.turn ? options.turn(value) : chatTurn(value, options.request);
  if (!options.analytics) return run(input);
  const span = options.analytics.start(!options.json);
  const stopped = () => turn.stopped() || turn.signal.aborted;
  const result = run({
    ...input,
    onText: () => {
      if (!stopped()) span.text();
    },
  });
  void result.then(
    (outcome) => {
      if (stopped()) span.cancel();
      else if (outcome.status === CHAT_TURN_STATUSES.COMPLETE) span.complete();
      else span.fail();
    },
    () => {
      if (stopped()) span.cancel();
      else span.fail();
    },
  );
  return result;
}
