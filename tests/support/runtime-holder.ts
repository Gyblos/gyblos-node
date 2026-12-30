import { withBuyerRuntime } from '@gyblos/node/buyer-runtime';

await withBuyerRuntime(process.env, async () => ({ close: async () => {} }));
process.stdout.write('held\n');
setInterval(() => undefined, 60_000);
