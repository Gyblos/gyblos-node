import type { ChatExecutors, ChatResult, FreeChatExecutor } from './free-sse';
import type { PersonalMask } from './personal-data';

export function maskedExecutors(
  scope: ChatExecutors,
  mask: PersonalMask,
): ChatExecutors {
  const received = (result: ChatResult): ChatResult => ({
    ...result,
    text: mask.shown(result.text),
    ...(result.reasoning && { reasoning: mask.shown(result.reasoning) }),
    ...(result.toolCalls
      ? { toolCalls: mask.shownCalls(result.toolCalls) }
      : {}),
  });
  const execute: FreeChatExecutor = async (
    input,
    signal,
    _onDelta,
    model,
    permission,
  ) =>
    received(
      await scope.execute(
        mask.sent(input),
        signal,
        undefined,
        model,
        permission,
      ),
    );
  const inner = scope.stream;
  if (!inner) return { execute };
  return {
    execute,
    stream: async (input, signal, onDelta, model, permission) => {
      const channel = mask.stream();
      const thoughts = mask.stream();
      let digest: string | undefined;
      const result = await inner(
        mask.sent(input),
        signal,
        async (fragment, requestDigest, thinking) => {
          digest = requestDigest ?? digest;
          const shown = (thinking ? thoughts : channel).next(fragment);
          if (shown) await onDelta(shown, digest, thinking);
        },
        model,
        permission,
      );
      const end = thoughts.flush();
      if (end) await onDelta(end, digest, true);
      const tail = channel.flush();
      if (tail) await onDelta(tail, digest);
      return received(result);
    },
  };
}
