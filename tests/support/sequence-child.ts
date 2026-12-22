import { openSellerSequence } from '@gyblos/node/public-sequence';

const sequence = await openSellerSequence({
  environment: process.env,
  nodeId: '1'.repeat(64),
});
await sequence.next();
process.stdout.write('ready\n');
for (;;) await sequence.next();
