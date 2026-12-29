import type { HomeEnvironment } from '@gyblos/config/home';
import { clientSummarySink } from '@gyblos/runtime/client-summary';
import { createLocalMeter } from '@gyblos/sdk-analytics/client';

import type { DesktopChatRequest } from './x402-chat-request';

export function desktopAnalytics(
  profile: string,
  environment: HomeEnvironment,
) {
  const options = clientSummarySink(environment, profile);
  return options && createLocalMeter(options);
}
export function measureReply(
  analytics: ReturnType<typeof desktopAnalytics>,
  request: DesktopChatRequest,
  accept?: (text: string) => void,
) {
  const span = analytics?.start(!!accept);
  const stopped = () =>
    request.signal.aborted || request.confirmed !== undefined;
  return {
    delta:
      span && accept
        ? (text: string) => {
            accept(text);
            if (text && !stopped()) span.text();
          }
        : accept,
    observe<T extends { text: string }>(work: Promise<T>) {
      if (span)
        void work.then(
          (reply) => {
            if (stopped()) return span.cancel();
            if (!accept && reply.text) span.text();
            span.complete();
          },
          () => {
            if (stopped()) span.cancel();
            else span.fail();
          },
        );
      return work;
    },
  };
}
