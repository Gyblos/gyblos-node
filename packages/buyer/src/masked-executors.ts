import type { ChatExecutors, ChatResult, FreeChatExecutor } from './free-sse';
import type { PersonalMask } from './personal-data';

export function maskedExecutors(
  scope: ChatExecutors,
  mask: PersonalMask,
): ChatExecutors {
  const shownResult = (result: ChatResult): ChatResult => ({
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
    shownResult(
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
      const asked = mask.sent(input);
      const channel = mask.stream();
      const thoughts = mask.stream();
      let digest: string | undefined;
      let received = '';
      let thought = '';
      const think = async (shown: string) => {
        thought += shown;
        if (shown) await onDelta(shown, digest, true);
      };
      const result = await inner(
        asked,
        signal,
        async (fragment, requestDigest, thinking) => {
          digest = requestDigest ?? digest;
          if (thinking) {
            received += fragment;
            return think(thoughts.next(fragment));
          }
          await think(thoughts.flush());
          const shown = channel.next(fragment);
          if (shown) await onDelta(shown, digest);
        },
        model,
        permission,
      );
      await think(thoughts.flush());
      const tail = channel.flush();
      if (tail) await onDelta(tail, digest);
      return {
        ...shownResult(result),
        ...(thought && received === result.reasoning && { reasoning: thought }),
      };
    },
  };
}
