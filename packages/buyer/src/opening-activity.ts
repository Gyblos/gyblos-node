import type { OpeningProgress } from '@gyblos/node/batch-buyer';

export function withOpeningActivity<
  Options extends { onOpeningProgress?: (progress: OpeningProgress) => void },
>(
  state: {
    readonly selections: ReadonlyMap<
      string,
      { readonly progress?: () => void }
    >;
  },
  options: Options,
): Options {
  const sink = options.onOpeningProgress;
  return {
    ...options,
    onOpeningProgress: (progress: OpeningProgress) => {
      state.selections.get(progress.requestId)?.progress?.();
      sink?.(progress);
    },
  };
}
