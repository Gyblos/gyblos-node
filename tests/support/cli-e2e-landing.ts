import {
  getCompiledTransactionMessageDecoder,
  getSignatureFromTransaction,
  getTransactionDecoder,
} from '@solana/kit';

export const CLI_E2E_SENDING = {
  LANDS: 'lands',
  REFUSED_BUT_LANDS: 'refused-but-lands',
} as const;
type CliE2eSending = (typeof CLI_E2E_SENDING)[keyof typeof CLI_E2E_SENDING];

const signatureOf = (wire: string) =>
  String(
    getSignatureFromTransaction(
      getTransactionDecoder().decode(Buffer.from(wire, 'base64')),
    ),
  );

const accountsOf = (wire: string) =>
  getCompiledTransactionMessageDecoder()
    .decode(
      getTransactionDecoder().decode(Buffer.from(wire, 'base64')).messageBytes,
    )
    .staticAccounts.map(String);

export function cliE2eLanding(land: (wire: string) => Promise<string>) {
  const sent: string[] = [];
  const failures: string[] = [];
  const touched = new Set<string>();
  const waiting = new Set<ReturnType<typeof setTimeout>>();
  let sending: CliE2eSending = CLI_E2E_SENDING.LANDS;
  let landMs = 0;
  const now = async (wire: string) => {
    try {
      const id = await land(wire);
      sent.push(id);
      for (const key of accountsOf(wire)) touched.add(key);
      return id;
    } catch (error) {
      failures.push(wire);
      throw error;
    }
  };
  return {
    sent: () => [...sent],
    touched: () => [...touched],
    landed: (wire: string) => sent.find((id) => id === signatureOf(wire)),
    failures: () => [...failures],
    after: (ms: number) => (landMs = ms),
    delayed: () => landMs > 0,
    sending: (next: CliE2eSending) => (sending = next),
    async send(wire: string) {
      if (sending === CLI_E2E_SENDING.LANDS && landMs === 0) return now(wire);
      const id = signatureOf(wire);
      const timer = setTimeout(() => {
        waiting.delete(timer);
        now(wire).catch(() => undefined);
      }, landMs);
      waiting.add(timer);
      if (sending === CLI_E2E_SENDING.REFUSED_BUT_LANDS)
        throw new Error('refused');
      return id;
    },
    clear() {
      for (const timer of waiting) clearTimeout(timer);
    },
  };
}
