import type { RecoveryIntent, RecoveryIntents } from './intents';

interface WithdrawPorts {
  intents: {
    read(): Promise<RecoveryIntents>;
    update(channelId: string, intent: RecoveryIntent | null): Promise<void>;
  };
  schedule(at: number, channelId: string): void;
  now(): number;
}

export function channelWithdraws(ports: WithdrawPorts) {
  async function withdraw(channelId: string) {
    const held = (await ports.intents.read())[channelId];
    const now = ports.now();
    const {
      halted: _halted,
      done: _done,
      ...kept
    } = held ?? { startedAt: now };
    if (!held || held.halted || held.done)
      await ports.intents.update(channelId, kept);
    ports.schedule(Math.max(now, kept.readyAt ?? now), channelId);
  }
  return {
    withdraw,
    async retry(channelId: string) {
      const readyAt = (await ports.intents.read())[channelId]?.readyAt;
      if (readyAt !== undefined && readyAt > ports.now()) return false;
      await withdraw(channelId);
      return true;
    },
    async requested(): Promise<ReadonlySet<string>> {
      const held = Object.entries(await ports.intents.read());
      return new Set(
        held
          .filter(([, intent]) => intent.requested && !intent.done)
          .map(([channelId]) => channelId),
      );
    },
  };
}
