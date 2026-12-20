import { signInAcceptanceBuyer } from '@gyblos/lab-harness/acceptance/buyer-session';
import { run } from '@gyblos/node-app/entry';

await signInAcceptanceBuyer();
await run(process.argv.slice(2));
