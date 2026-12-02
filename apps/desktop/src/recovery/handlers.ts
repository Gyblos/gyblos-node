import { RECOVERY_STATE, type RecoveryChannel } from '../recovery-model';

interface Sender {
  sender: unknown;
  senderFrame: unknown;
}
interface RecoveryPorts {
  accepts(event: Sender): boolean;
  payer(): string | null;
  rows(): Promise<RecoveryChannel[]>;
  run(channelId: string, payer: string): Promise<boolean>;
  open(signature: string): Promise<void>;
  now(): number;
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
    async list(event: Sender, args: readonly unknown[]) {
      if (!ports.accepts(event) || args.length) return null;
      try {
        return await ports.rows();
      } catch {
        return null;
      }
    },
    async start(event: Sender, args: readonly unknown[]) {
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
        return null;
      }
    },
    async openTransaction(event: Sender, args: readonly unknown[]) {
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
        return false;
      }
    },
  };
}
