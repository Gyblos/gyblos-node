export const CHANNEL_PREPARATION = { delayMs: 400 } as const;

export interface ChannelPreparationOptions {
  delayMs?: number;
  prepare(offerId: string): void;
}

export function channelPreparationTrigger(options: ChannelPreparationOptions) {
  const delayMs = options.delayMs ?? CHANNEL_PREPARATION.delayMs;
  let timer: ReturnType<typeof setTimeout> | undefined;
  const cancel = () => {
    if (timer !== undefined) clearTimeout(timer);
    timer = undefined;
  };
  return {
    select(offerId: string | undefined) {
      cancel();
      if (offerId === undefined) return;
      timer = setTimeout(() => {
        timer = undefined;
        options.prepare(offerId);
      }, delayMs);
    },
    dispose: cancel,
  };
}
