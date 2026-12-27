import {
  SESSION_CODES,
  type SessionCode,
} from '@gyblos/protocol/payment-session';

export function createRecoveries() {
  const settling = new Map<string, Promise<boolean>>();
  const recovering = new Map<string, Promise<boolean>>();
  const shared = (
    running: Map<string, Promise<boolean>>,
    id: string,
    work: () => Promise<boolean>,
  ) => {
    const current = running.get(id);
    if (current) return current;
    const task = Promise.resolve()
      .then(work)
      .finally(() => running.delete(id));
    running.set(id, task);
    return task;
  };
  return {
    recovering: (id: string) => recovering.has(id),
    recovered: (id: string) => recovering.get(id)?.catch(() => undefined),
    settling: (id: string, work: () => Promise<boolean>) =>
      shared(settling, id, work),
    recovery: (id: string, work: () => Promise<boolean>) =>
      shared(recovering, id, work),
  };
}
export function createBlock() {
  const blocked = new Map<string, { code: SessionCode; revision: number }>();
  let revision = 0;
  const isBlocked = (id?: string) =>
    id === undefined ? blocked.size > 0 : blocked.has(id);
  const reason = (id?: string) =>
    (id === undefined ? blocked.values().next().value : blocked.get(id))
      ?.code ?? SESSION_CODES.UNVERIFIED;
  return {
    revision: () => revision,
    reason,
    isBlocked,
    uncertain(id: string, code: SessionCode = SESSION_CODES.UNVERIFIED) {
      blocked.set(id, { code, revision: ++revision });
    },
    clear(observed: number, id?: string) {
      for (const [seller, entry] of blocked)
        if ((id ?? seller) === seller && entry.revision <= observed)
          blocked.delete(seller);
    },
  };
}
