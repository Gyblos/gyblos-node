import {
  getSignatureFromTransaction,
  getTransactionDecoder,
} from '@solana/kit';

export function cliE2eLanding(land: (wire: string) => Promise<string>) {
  const sent: string[] = [];
  const failures: string[] = [];
  const waiting = new Set<ReturnType<typeof setTimeout>>();
  let landMs = 0;
  const now = async (wire: string) => {
    try {
      const id = await land(wire);
      sent.push(id);
      return id;
    } catch (error) {
      failures.push(wire);
      throw error;
    }
  };
  return {
    sent: () => [...sent],
    failures: () => [...failures],
    after: (ms: number) => (landMs = ms),
    async send(wire: string) {
      if (landMs === 0) return now(wire);
      const timer = setTimeout(() => {
        waiting.delete(timer);
        now(wire).catch(() => undefined);
      }, landMs);
      waiting.add(timer);
      return String(
        getSignatureFromTransaction(
          getTransactionDecoder().decode(Buffer.from(wire, 'base64')),
        ),
      );
    },
    clear() {
      for (const timer of waiting) clearTimeout(timer);
    },
  };
}
