import type { HomeEnvironment } from '@gyblos/config/home';
import { clientSummarySink } from '@gyblos/runtime/client-summary';
import { createLocalMeter } from '@gyblos/sdk-analytics/client';

export function desktopAnalytics(
  profile: string,
  environment: HomeEnvironment,
) {
  const options = clientSummarySink(environment, profile);
  return options && createLocalMeter(options);
}
export function measureReply(
  analytics: ReturnType<typeof desktopAnalytics>,
  signal: AbortSignal,
  accept?: (text: string) => void,
) {
  const span = analytics?.start(!!accept);
  return {
    delta:
      span && accept
        ? (text: string) => {
            accept(text);
            if (text && !signal.aborted) span.text();
          }
        : accept,
    observe<T extends { text: string }>(work: Promise<T>) {
      if (span)
        void work.then(
          (reply) => {
            if (signal.aborted) return span.cancel();
            if (!accept && reply.text) span.text();
            span.complete();
          },
          () => {
            if (signal.aborted) span.cancel();
            else span.fail();
          },
        );
      return work;
    },
  };
}
