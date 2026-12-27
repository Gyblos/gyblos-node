import { PAYER_REBIND, type PayerRebind } from './x402/constants';

interface PayerPorts {
  active(): Promise<string | null>;
  key(address: string): Promise<Uint8Array | null>;
  payer(): string | null;
  deliver(key: Uint8Array): boolean;
  rebind(address: string): Promise<PayerRebind>;
  bound?(): void;
}

export function payerSync(ports: PayerPorts) {
  let running: Promise<void> | null = null;
  let queued = false;
  let queuedWallet = false;
  let refused: string | null = null;
  let bound: string | null = null;
  async function once(walletChanged: boolean) {
    if (walletChanged) refused = null;
    const active = await ports.active();
    if (!active) return;
    const before = ports.payer();
    if (before !== active && refused !== active) {
      const result = await ports.rebind(active);
      if (result === PAYER_REBIND.REFUSED) refused = active;
    }
    const payer = ports.payer();
    try {
      if (payer === active) await deliver(active);
    } finally {
      if (payer !== before || (payer === active && bound !== active)) {
        bound = payer;
        ports.bound?.();
      }
    }
  }
  async function deliver(active: string) {
    const key = await ports.key(active);
    if (!key) return;
    try {
      ports.deliver(key);
    } finally {
      key.fill(0);
    }
  }
  async function loop(walletChanged: boolean) {
    let next = walletChanged;
    do {
      queued = false;
      queuedWallet = false;
      await once(next).catch(() => {});
      next = queuedWallet;
    } while (queued);
  }
  return (walletChanged = false) => {
    if (running) {
      queued = true;
      queuedWallet ||= walletChanged;
      return running;
    }
    running = loop(walletChanged).finally(() => {
      running = null;
    });
    return running;
  };
}
