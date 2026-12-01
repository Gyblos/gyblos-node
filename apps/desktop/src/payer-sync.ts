interface PayerPorts {
  active(): Promise<string | null>;
  key(address: string): Promise<Uint8Array | null>;
  payer(): string | null;
  deliver(key: Uint8Array): boolean;
  rebind(address: string): Promise<void>;
}

export function payerSync(ports: PayerPorts) {
  let running: Promise<void> | null = null;
  let queued = false;
  let queuedRebind = false;
  async function once(rebind: boolean) {
    const active = await ports.active();
    if (!active) return;
    if (rebind && ports.payer() !== active)
      await ports.rebind(active).catch(() => {});
    const bound = ports.payer();
    const key = bound ? await ports.key(bound) : null;
    if (!key) return;
    try {
      ports.deliver(key);
    } finally {
      key.fill(0);
    }
  }
  async function loop(rebind: boolean) {
    let next = rebind;
    do {
      queued = false;
      queuedRebind = false;
      await once(next).catch(() => {});
      next = queuedRebind;
    } while (queued);
  }
  return (rebind = false) => {
    if (running) {
      queued = true;
      queuedRebind ||= rebind;
      return running;
    }
    running = loop(rebind).finally(() => {
      running = null;
    });
    return running;
  };
}
