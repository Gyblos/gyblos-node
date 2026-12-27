import { CONTROL_LIMITS } from '@gyblos/protocol/constants';

import { testRenewal } from '../support/cli-e2e-renewal';
import { CLI_E2E_SLOW } from '../support/cli-e2e-slow';

const renewals = [
  {
    title:
      'a question whose quote ends while its spent channel closes is quoted again and answered once on one new channel',
    closeFinalMs: CONTROL_LIMITS.quoteLifetimeMs,
  },
  {
    title:
      'a question whose quote is about to end when its spent channel is closed is answered once on one new channel',
    closeFinalMs: CONTROL_LIMITS.quoteLifetimeMs - CLI_E2E_SLOW.finalMs,
  },
];

for (const renewal of renewals) testRenewal(renewal);
