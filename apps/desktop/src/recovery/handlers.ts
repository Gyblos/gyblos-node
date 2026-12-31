import { RECOVERY_STATE, type RecoveryChannel } from '../recovery-model';
import type { FrameSender } from '../window-owner';
import { RECOVERY_PHASES, type RecoveryPhase } from './constants';

interface RecoveryPorts {
  accepts(event: FrameSender): boolean;
  payer(): string | null;
  rows(): Promise<RecoveryChannel[]>;
  run(channelId: string, payer: string): Promise<boolean>;
  open(signature: string): Promise<void>;
  now(): number;
  failed(phase: RecoveryPhase): void;
}
function ready(row: RecoveryChannel, now: number) {
  return (
    row.state === RECOVERY_STATE.GONE ||
    (row.state === RECOVERY_STATE.WAITING &&
      (row.readyAt === undefined || row.readyAt <= now))
  );
}
export function recoveryHandlers(ports: RecoveryPorts) {
  const find = async (channelId: string) =>
    (await ports.rows()).find((row) => row.channelId === channelId);
  return {
    async list(event: FrameSender, args: readonly unknown[]) {
      if (!ports.accepts(event) || args.length) return null;
      try {
        return await ports.rows();
      } catch {
        ports.failed(RECOVERY_PHASES.LIST);
        return null;
      }
    },
    async start(event: FrameSender, args: readonly unknown[]) {
      const [channelId, expected] = args;
      if (
        !ports.accepts(event) ||
        args.length !== 2 ||
        typeof channelId !== 'string' ||
        typeof expected !== 'string'
      )
        return null;
      try {
        const payer = ports.payer();
        if (!payer || payer !== expected) return null;
        const row = await find(channelId);
        if (!row) return null;
        if (ready(row, ports.now())) await ports.run(channelId, payer);
        if (!ports.accepts(event)) return null;
        return (await find(channelId)) ?? null;
      } catch {
        ports.failed(RECOVERY_PHASES.START);
        return null;
      }
    },
    async openTransaction(event: FrameSender, args: readonly unknown[]) {
      if (
        !ports.accepts(event) ||
        args.length !== 1 ||
        typeof args[0] !== 'string'
      )
        return false;
      try {
        const row = await find(args[0]);
        if (!row?.signature) return false;
        await ports.open(row.signature);
        return true;
      } catch {
        ports.failed(RECOVERY_PHASES.OPEN);
        return false;
      }
    },
  };
}
