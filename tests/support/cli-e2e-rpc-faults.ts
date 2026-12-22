import type { ServerResponse } from 'node:http';
import { setTimeout as delay } from 'node:timers/promises';

export const CLI_E2E_SIDES = { BUYER: 'buyer', SELLER: 'seller' } as const;
export type CliE2eSide = (typeof CLI_E2E_SIDES)[keyof typeof CLI_E2E_SIDES];

export type CliE2eRpcFault =
  | { status: number; retryAfter?: string }
  | { hangs: true }
  | { stale: true }
  | { lostReply: number };

export type CliE2eRpcFaults = (
  methods: readonly string[],
  side: CliE2eSide,
) => CliE2eRpcFault | undefined;

export function cliE2eRpcConditions() {
  let delayMs = 0;
  let faults: CliE2eRpcFaults = () => undefined;
  const failures = new Map<string, number>();
  return {
    replyAfter: (ms: number) => (delayMs = ms),
    failing: (rule: CliE2eRpcFaults = () => undefined) => (faults = rule),
    failed: () => new Map(failures),
    async reply(
      outgoing: ServerResponse,
      side: CliE2eSide,
      methods: readonly string[],
      answer: (stale: boolean) => Promise<string>,
    ) {
      if (delayMs > 0) await delay(delayMs);
      const fault = faults(methods, side);
      if (fault)
        for (const method of methods)
          failures.set(method, (failures.get(method) ?? 0) + 1);
      if (fault && 'hangs' in fault) return;
      if (fault && 'status' in fault) {
        outgoing.writeHead(fault.status, {
          ...(fault.retryAfter && { 'retry-after': fault.retryAfter }),
        });
        outgoing.end();
        return;
      }
      const text = await answer(fault !== undefined && 'stale' in fault);
      if (fault && 'lostReply' in fault) {
        outgoing.writeHead(fault.lostReply).end();
        return;
      }
      outgoing.writeHead(200, { 'content-type': 'application/json' });
      outgoing.end(text);
    },
  };
}
