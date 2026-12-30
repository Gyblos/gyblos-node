import type { createSolanaRpc } from '@solana/kit';
import { UPTO_CHANNEL_ACCOUNT } from 'x402-upto-metered';

type Rpc = ReturnType<typeof createSolanaRpc>;

const STATUS_OFFSET = 3;

export function withOpenAccount(rpc: Rpc, channelId: string): Rpc {
  return new Proxy(rpc, {
    get: (target, name) => {
      if (name !== 'getAccountInfo')
        return Reflect.get(target, name, target) as unknown;
      return (...args: Parameters<Rpc['getAccountInfo']>) => ({
        send: async () => {
          const found = await target.getAccountInfo(...args).send();
          const data: unknown = found.value?.data;
          if (args[0] !== channelId || !Array.isArray(data)) return found;
          const account = Buffer.from(String(data[0]), 'base64');
          account[STATUS_OFFSET] = UPTO_CHANNEL_ACCOUNT.statuses.OPEN;
          return {
            ...found,
            value: {
              ...found.value,
              data: [account.toString('base64'), 'base64'],
            },
          };
        },
      });
    },
  });
}
