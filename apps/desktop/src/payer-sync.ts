interface PayerPorts {
  key(): Promise<{ address: string; key: Uint8Array } | null>;
  payer(): string | null;
  deliver(key: Uint8Array): boolean;
  rebind(address: string): Promise<void>;
}

export function payerSync(ports: PayerPorts) {
  let running: Promise<void> | null = null;
  let again = false;
  async function once() {
    const current = await ports.key();
    if (!current) return;
    try {
      if (ports.payer() !== current.address)
        await ports.rebind(current.address);
      if (ports.payer() === current.address) ports.deliver(current.key);
    } finally {
      current.key.fill(0);
    }
  }
  async function loop() {
    do {
      again = false;
      await once().catch(() => {});
    } while (again);
  }
  return () => {
    if (running) {
      again = true;
      return running;
    }
    running = loop().finally(() => {
      running = null;
    });
    return running;
  };
}
